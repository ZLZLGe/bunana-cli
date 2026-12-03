import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { checkPath, privateDir } from './storage.js'
import { toolFor } from './catalog.js'
const run = promisify(execFile)
export async function detect(ctx, id) {
  const { bin } = toolFor(id)
  // Some official executables initialize their profile even for --version.
  privateDir(checkPath(ctx, ctx.state))
  const home = fs.mkdtempSync(path.join(ctx.state, 'detect-'))
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'Roaming'),
    LOCALAPPDATA: path.join(home, 'Local'),
    NO_COLOR: '1',
  }
  const command = process.platform === 'win32' ? 'cmd.exe' : bin
  const args = process.platform === 'win32' ? ['/d', '/c', bin, '--version'] : ['--version']
  try {
    const { stdout } = await run(command, args, {
      cwd: home,
      env,
      timeout: 6500,
      maxBuffer: 16000,
      windowsHide: true,
    })
    return stdout.match(/\b(\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?)/)?.[1] || '未知版本'
  } catch {
    return null
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 })
  }
}
