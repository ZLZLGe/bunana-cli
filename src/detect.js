import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { checkPath, privateDir } from './storage.js'
import { toolFor } from './catalog.js'
const run = promisify(execFile)
async function installedDesktop(ctx, id) {
  const isCodex = id === 'codex'
  if (process.platform === 'darwin') {
    const names = isCodex ? ['Codex', 'ChatGPT'] : ['Claude']
    const identifier = isCodex ? 'com.openai.codex' : 'com.anthropic.claudefordesktop'
    for (const root of [path.join(ctx.home, 'Applications'), '/Applications']) {
      for (const name of names) {
        const bundle = path.join(root, name + '.app', 'Contents')
        const plist = path.join(bundle, 'Info.plist')
        if (!fs.existsSync(plist)) continue
        const read = async (key) =>
          (await run('/usr/bin/plutil', ['-extract', key, 'raw', plist])).stdout.trim()
        try {
          if ((await read('CFBundleIdentifier')) === identifier)
            return { version: await read('CFBundleShortVersionString'), bundle }
        } catch {}
      }
    }
  } else if (process.platform === 'win32') {
    // Store applications and the standalone Claude installer have separate install locations.
    const pkg = isCodex ? 'OpenAI.Codex' : 'Claude'
    try {
      const { stdout } = await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `(Get-AppxPackage -Name '${pkg}' | Select-Object -First 1).Version`,
        ],
        { timeout: 4500, windowsHide: true },
      )
      const version = stdout.trim()
      if (/^\d+(?:\.\d+)+$/.test(version)) return { version }
    } catch {}
    if (!isCodex) {
      const exe = path.join(
        ctx.env.LOCALAPPDATA || path.join(ctx.home, 'AppData', 'Local'),
        'AnthropicClaude',
        'claude.exe',
      )
      if (fs.existsSync(exe)) return { version: '已检测到' }
    }
  } else if (
    !isCodex &&
    [
      '/opt/Claude/claude',
      '/usr/lib/claude-desktop/claude-desktop',
      '/opt/claude-desktop/claude-desktop',
    ].some((file) => fs.existsSync(file))
  ) {
    return { version: '已检测到' }
  }
  return null
}

async function isolatedCommand(ctx, binary, args, maxBuffer = 16000) {
  // Some official executables initialize their profile even for --version.
  privateDir(checkPath(ctx, ctx.state))
  const home = fs.mkdtempSync(path.join(ctx.state, 'detect-'))
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    PATHEXT: process.env.PATHEXT,
    HOME: home,
    CFFIXED_USER_HOME: home,
    CODEX_HOME: path.join(home, '.codex'),
    USERPROFILE: home,
    APPDATA: path.join(home, 'Roaming'),
    LOCALAPPDATA: path.join(home, 'Local'),
    NO_COLOR: '1',
  }
  try {
    const useCmd = process.platform === 'win32' && !path.isAbsolute(binary)
    const { stdout } = await run(
      useCmd ? 'cmd.exe' : binary,
      useCmd ? ['/d', '/c', binary, ...args] : args,
      {
        cwd: home,
        env,
        timeout: 6500,
        maxBuffer,
        windowsHide: true,
      },
    )
    return stdout
  } catch {
    return null
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 })
  }
}

export async function detect(ctx, id) {
  const app = ['codex', 'claude-desktop'].includes(id) ? await installedDesktop(ctx, id) : null
  const { bin } = toolFor(id)
  if (!bin) return app?.version || null
  const stdout = await isolatedCommand(ctx, bin, ['--version'])
  const cli =
    stdout === null ? null : stdout.match(/\b(\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?)/)?.[1] || '未知版本'
  if (id === 'codex' && app)
    return [cli && 'CLI ' + cli, '桌面版 ' + app.version].filter(Boolean).join(' · ')
  return cli
}

// Use the installed client's own capabilities for exact model IDs. No account or user config is read.
export async function bundledCodexModels(ctx) {
  const app = await installedDesktop(ctx, 'codex')
  const bundled = app?.bundle && path.join(app.bundle, 'Resources', 'codex-cli', 'bin', 'codex')
  for (const binary of [bundled && fs.existsSync(bundled) && bundled, 'codex'].filter(Boolean)) {
    const output = await isolatedCommand(
      ctx,
      binary,
      ['debug', 'models', '--bundled'],
      8 * 1024 * 1024,
    )
    if (!output) continue
    try {
      const { models } = JSON.parse(output)
      if (Array.isArray(models)) return models
    } catch {}
  }
  return []
}
