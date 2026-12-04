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
const removeOpts = { force: true, maxRetries: 5, retryDelay: 50 }
const winSidCache = new WeakMap()

export function isWSL(ctx, platform = ctx?.platform ?? process.platform) {
  if (platform !== 'linux') return false
  const env = ctx?.preview ? process.env : (ctx?.env ?? process.env)
  return Boolean(env?.WSL_DISTRO_NAME)
}

export function pathKey(file, platform = process.platform) {
  if (platform !== 'win32') return file
  return path.win32.normalize(file).toLowerCase()
}

export function findPathKey(map, target, platform = process.platform) {
  if (!map) return null
  if (Object.hasOwn(map, target)) return target
  if (platform !== 'win32') return null
  const key = pathKey(target, platform)
  return Object.keys(map).find((k) => pathKey(k, platform) === key) ?? null
}

export function redactError(err, fallback = '操作失败') {
  const raw = typeof err === 'string' ? err : err?.message || fallback
  return String(raw)
    .replace(/(?:sk-|bc_)[\w-]{6,}|Bearer\s+\S+/gi, '[已隐藏]')
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]+)?/g, '[已隐藏]')
}

export function protect(
  file,
  directory = false,
  platform = process.platform,
  execute = execFileSync,
) {
  if (platform !== 'win32') return fs.chmodSync(file, directory ? 0o700 : 0o600)
  let sid = winSidCache.get(execute)
  if (!sid) {
    const identity = execute('whoami', ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    sid = identity.match(/S-1-[0-9-]+/)?.[0]
    if (!sid) throw Error('无法识别当前 Windows 用户')
    winSidCache.set(execute, sid)
  }
  const perms = directory ? ':(OI)(CI)F' : ':F'
  try {
    execute(
      'icacls',
      [file, '/inheritance:r', '/grant:r', '*' + sid + perms, '/grant:r', '*S-1-5-18' + perms],
      { stdio: 'ignore', windowsHide: true },
    )
  } catch {
    // Non-NTFS filesystems (FAT32/exFAT/SMB) do not support NTFS ACLs.
  }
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
export async function writeText(file, value, { private: isPrivate = false } = {}) {
  if (value === null) {
    fs.rmSync(file, removeOpts)
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: isPrivate ? 0o700 : 0o755 })
  const tmp = path.join(path.dirname(file), '.bunana-' + randomUUID() + '.tmp')
  const fd = fs.openSync(tmp, 'wx', isPrivate ? 0o600 : 0o666)
  try {
    try {
      if (isPrivate) protect(tmp)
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
    fs.rmSync(tmp, removeOpts)
  }
}
export const jsonText = (x) => JSON.stringify(x, null, 2) + '\n'
export async function locked(ctx, scope, action, { link = fs.linkSync } = {}) {
  checkPath(ctx, ctx.state)
  privateDir(ctx.state)
  const file = path.join(ctx.state, scope + '.lock')
  // Publish a fully populated lock atomically. A dead owner's lock can be reclaimed.
  const ticket = file + '.' + randomUUID()
  fs.writeFileSync(ticket, String(process.pid), { mode: 0o600, flag: 'wx' })
  try {
    const until = Date.now() + 15000
    let useLink = true
    let emptySeen = false
    for (;;) {
      try {
        if (useLink) {
          link(ticket, file)
        } else {
          const fd = fs.openSync(file, 'wx', 0o600)
          try {
            fs.writeFileSync(fd, String(process.pid))
          } finally {
            fs.closeSync(fd)
          }
        }
        break
      } catch (e) {
        if (
          useLink &&
          ['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EPERM', 'UNKNOWN'].includes(e.code)
        ) {
          useLink = false
          continue
        }
        if (e.code !== 'EEXIST') throw e
        let raw
        try {
          raw = fs.readFileSync(file, 'utf8')
        } catch (err) {
          if (err.code === 'ENOENT') continue
          throw err
        }
        const trimmed = raw.trim()
        const pid = Number(trimmed)
        let dead = false
        if (!trimmed) {
          // Wait one tick in case a non-link fallback writer has not flushed its PID yet.
          if (emptySeen) dead = true
          else emptySeen = true
        } else if (!Number.isInteger(pid) || pid <= 0) {
          dead = true
        } else {
          emptySeen = false
          try {
            process.kill(pid, 0)
          } catch (err) {
            if (err.code === 'ESRCH') dead = true
            else if (err.code !== 'EPERM') throw err
          }
        }
        if (dead) {
          // Serialize reclamation: a second waiter must not unlink the next live owner's lock.
          const guard = file + '.reclaim'
          let held = false
          try {
            fs.mkdirSync(guard)
            held = true
            if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === raw)
              fs.rmSync(file, removeOpts)
          } catch (reclaim) {
            if (reclaim.code === 'EEXIST') {
              try {
                if (Date.now() - fs.statSync(guard).mtimeMs > 5000)
                  fs.rmSync(guard, { recursive: true, ...removeOpts })
              } catch {}
            } else if (reclaim.code !== 'ENOENT') {
              throw reclaim
            }
          } finally {
            if (held) fs.rmSync(guard, { recursive: true, ...removeOpts })
          }
        }
        if (Date.now() >= until) throw Error('另一个 BuNaNa 操作正在进行，请稍后重试')
        await delay(40)
      }
    }
    try {
      return await action()
    } finally {
      fs.rmSync(file, removeOpts)
    }
  } finally {
    fs.rmSync(ticket, removeOpts)
  }
}
