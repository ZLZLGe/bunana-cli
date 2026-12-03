import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

export function context(preview, home = os.homedir(), env = process.env) {
  let gateway = 'https://bananacode.online'
  let targetHome = home
  if (preview) {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(preview) || new URL(preview).origin !== preview)
      throw Error('预览地址必须是本机端口')
    gateway = preview
    targetHome = path.join(home, '.bunana-preview', new URL(preview).port)
  }
  return {
    gateway,
    preview: Boolean(preview),
    previewRoot: preview ? home : null,
    home: targetHome,
    state: path.join(targetHome, '.bunana'),
    env: preview ? {} : env,
  }
}

export function checkPath(ctx, file) {
  if (!ctx.preview) return file
  const rel = path.relative(ctx.home, file)
  if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep))
    throw Error('路径超出预览目录')
  let current = ctx.previewRoot
  for (const part of path.relative(ctx.previewRoot, file).split(path.sep)) {
    current = path.join(current, part)
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw Error('预览目录含符号链接，请检查隔离目录')
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  return file
}
export function protect(
  file,
  directory = false,
  platform = process.platform,
  execute = execFileSync,
) {
  if (platform !== 'win32') return fs.chmodSync(file, directory ? 0o700 : 0o600)
  const identity = execute('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' })
  const sid = identity.match(/S-1-[0-9-]+/)?.[0]
  if (!sid) throw Error('无法识别当前 Windows 用户')
  execute(
    'icacls',
    [file, '/inheritance:r', '/grant:r', '*' + sid + (directory ? ':(OI)(CI)F' : ':F')],
    { stdio: 'ignore' },
  )
}

export function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  protect(dir, true)
}
export function readText(file) {
  try {
    const st = fs.lstatSync(file)
    if (!st.isFile()) throw Error('配置路径不是常规文件：' + file)
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}
export function readJSON(file, fallback = null) {
  const raw = readText(file)
  if (raw === null) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    throw Error('本地状态文件格式有误，请检查 ' + path.basename(file))
  }
}
export async function writeText(file, value) {
  if (value === null) {
    fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = path.join(path.dirname(file), '.bunana-' + randomUUID() + '.tmp')
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try {
      protect(tmp)
      fs.writeFileSync(fd, value)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file)
        break
      } catch (e) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || attempt === 5) throw e
        await delay(Math.min(50 * 2 ** attempt, 400))
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
export const jsonText = (x) => JSON.stringify(x, null, 2) + '\n'
export async function locked(ctx, scope, action) {
  checkPath(ctx, ctx.state)
  privateDir(ctx.state)
  const file = path.join(ctx.state, scope + '.lock')
  // Publish a fully populated lock atomically. A dead owner's lock can be reclaimed.
  const ticket = file + '.' + randomUUID()
  fs.writeFileSync(ticket, String(process.pid), { mode: 0o600, flag: 'wx' })
  try {
    const until = Date.now() + 15000
    for (;;) {
      try {
        fs.linkSync(ticket, file)
        break
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        let pid
        try {
          pid = Number(fs.readFileSync(file, 'utf8'))
        } catch (err) {
          if (err.code === 'ENOENT') continue
          throw err
        }
        try {
          process.kill(pid, 0)
        } catch (err) {
          if (err.code === 'ESRCH') {
            // Serialize reclamation: a second waiter must not unlink the next live owner's lock.
            const guard = file + '.reclaim'
            let held = false
            try {
              fs.mkdirSync(guard)
              held = true
              if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === String(pid))
                fs.rmSync(file, { force: true })
            } catch (reclaim) {
              if (!['EEXIST', 'ENOENT'].includes(reclaim.code)) throw reclaim
            } finally {
              if (held) fs.rmdirSync(guard)
            }
          }
        }
        if (Date.now() >= until) throw Error('另一个 BuNaNa 操作正在进行，请稍后重试')
        await delay(40)
      }
    }
    try {
      return await action()
    } finally {
      fs.rmSync(file, { force: true })
    }
  } finally {
    fs.rmSync(ticket, { force: true })
  }
}
