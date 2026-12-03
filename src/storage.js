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
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(preview) || new URL(preview).origin !== preview) throw Error('预览地址必须是本机端口')
    gateway = preview
    targetHome = path.join(home, '.bunana-preview', new URL(preview).port)
  }
  return { gateway, preview: Boolean(preview), home: targetHome, state: path.join(targetHome, '.bunana'), env: preview ? {} : env }
}

export function protect(file, directory = false) {
  if (process.platform !== 'win32') return fs.chmodSync(file, directory ? 0o700 : 0o600)
  const identity = execFileSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' })
  const sid = identity.match(/S-1-[0-9-]+/)?.[0]
  if (!sid) throw Error('无法识别当前 Windows 用户')
  execFileSync('icacls', [file, '/inheritance:r', '/grant:r', '*' + sid + (directory ? ':(OI)(CI)F' : ':F')], { stdio: 'ignore' })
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
  } catch (e) { if (e.code === 'ENOENT') return null; throw e }
}
export function readJSON(file, fallback = null) {
  const raw = readText(file)
  return raw === null ? fallback : JSON.parse(raw)
}
export async function writeText(file, value) {
  if (value === null) { fs.rmSync(file, { force: true }); return }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = path.join(path.dirname(file), '.bunana-' + randomUUID() + '.tmp')
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try {
    try { protect(tmp); fs.writeFileSync(fd, value); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(tmp, file); break } catch (e) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code) || attempt === 5) throw e
        await delay(Math.min(50 * 2 ** attempt, 400))
      }
    }
  } finally { fs.rmSync(tmp, { force: true }) }
}
export const jsonText = x => JSON.stringify(x, null, 2) + '\n'
export async function locked(ctx, scope, action) {
  privateDir(ctx.state)
  const file = path.join(ctx.state, scope + '.lock')
  // Publish a fully populated lock atomically. A dead owner's lock can be reclaimed.
  const ticket = file + '.' + randomUUID()
  fs.writeFileSync(ticket, String(process.pid), { mode: 0o600, flag: 'wx' })
  try {
    const until = Date.now() + 15000
    for (;;) {
      try { fs.linkSync(ticket, file); break } catch (e) {
        if (e.code !== 'EEXIST') throw e
        let pid
        try { pid = Number(fs.readFileSync(file, 'utf8')) } catch (err) { if (err.code === 'ENOENT') continue; throw err }
        try { process.kill(pid, 0) } catch (err) {
          if (err.code === 'ESRCH' && fs.existsSync(file) && fs.readFileSync(file, 'utf8') === String(pid)) { fs.rmSync(file, { force: true }); continue }
        }
        if (Date.now() >= until) throw Error('另一个 BuNaNa 操作正在进行，请稍后重试')
        await delay(40)
      }
    }
    try { return await action() } finally { fs.rmSync(file, { force: true }) }
  } finally { fs.rmSync(ticket, { force: true }) }
}
