import { spawn } from 'node:child_process'
import readline from 'node:readline/promises'
import { redactError } from './storage.js'

const valueFlags = new Set([
  'code',
  'local-preview',
  'model',
  'snapshot',
  'snapshot-dir',
  'confirm-key',
])

export function parseArgs(argv) {
  const flags = Object.create(null)
  const words = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--') {
      words.push(...argv.slice(i + 1))
      break
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq >= 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1)
      } else {
        const name = arg.slice(2)
        if (valueFlags.has(name) && i + 1 < argv.length) flags[name] = argv[++i]
        else flags[name] = true
      }
    } else if (!arg.startsWith('-')) {
      words.push(arg)
    }
  }
  return {
    words,
    flag: (name) => (typeof flags[name] === 'string' ? flags[name] : undefined),
    has: (name) => Object.hasOwn(flags, name),
  }
}

export function headless(platform = process.platform, env = process.env) {
  if (env.SSH_CONNECTION || env.SSH_TTY || env.SSH_CLIENT) return true
  return platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY && !env.WSL_DISTRO_NAME
}

function normalizeHttpURL(url) {
  const parsed = new URL(url)
  if (!/^https?:$/.test(parsed.protocol)) throw Error('链接格式错误')
  return parsed.href
}

function powershellStartProcess(url) {
  const escaped = url
    .replace(/['\u2018\u2019\u201a\u201b]/g, (ch) => (ch === "'" ? "''" : encodeURIComponent(ch)))
    .replace(/[^\x20-\x7e]/g, (ch) => encodeURIComponent(ch))
  return {
    exe: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Start-Process -FilePath '" + escaped + "'",
    ],
  }
}

export function openCommands(url, platform = process.platform, env = process.env) {
  const safeUrl = normalizeHttpURL(url)
  if (platform === 'win32') {
    return [
      { exe: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', safeUrl] },
      powershellStartProcess(safeUrl),
    ]
  }
  if (platform === 'darwin') return [{ exe: 'open', args: [safeUrl] }]
  if (env.WSL_DISTRO_NAME) {
    return [
      { exe: 'wslview', args: [safeUrl] },
      powershellStartProcess(safeUrl),
      { exe: 'explorer.exe', args: [safeUrl], okCodes: [0, 1] },
    ]
  }
  return [{ exe: 'xdg-open', args: [safeUrl] }]
}

export async function openURL(
  url,
  { platform = process.platform, env = process.env, launcher = spawn, timeoutMs = 1500 } = {},
) {
  const safeUrl = normalizeHttpURL(url)
  for (const { exe, args, okCodes = [0] } of openCommands(safeUrl, platform, env)) {
    try {
      await new Promise((resolve, reject) => {
        const proc = launcher(exe, args, {
          stdio: 'ignore',
          windowsHide: true,
          detached: true,
        })
        let settled = false
        const done = (fn, arg) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          proc.unref?.()
          fn(arg)
        }
        const timer = setTimeout(() => done(resolve), timeoutMs)
        timer.unref?.()
        proc.once('error', (err) => done(reject, err))
        proc.once('exit', (code) =>
          okCodes.includes(code) ? done(resolve) : done(reject, Error('浏览器未打开')),
        )
      })
      return true
    } catch {}
  }
  console.log('请用浏览器打开', safeUrl)
  return false
}

export async function wizard(actions, ctx) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    for (;;) {
      const state = await actions.overview()
      console.log(
        '\n' +
          state.user.username +
          ' · 余额 ' +
          state.user.balance +
          ' · ' +
          (state.user.key?.mask || '未绑定 Key'),
      )
      state.tools.forEach((t, i) =>
        console.log(
          i +
            1 +
            '. ' +
            t.name +
            ' · ' +
            (t.active ? '已接入' : '未接入') +
            ' · ' +
            t.paths.join('，') +
            (t.hint ? '\n   ' + t.hint : '') +
            (t.wslHint ? '\n   [WSL] ' + t.wslHint : ''),
        ),
      )
      const selected = (
        await rl.question('输入工具序号，或输入 分组 / 充值 / 诊断 / 退出：')
      ).trim()
      if (selected === '退出' || selected.toLowerCase() === 'q' || !selected) return
      try {
        if (selected === '充值') {
          console.log(state.topup)
          continue
        }
        if (selected === '诊断') {
          console.log((await actions.diagnose({})).report)
          continue
        }
        if (selected === '分组') {
          const choices = state.groups.filter(Boolean).join('，') || '无'
          console.log('可选分组：' + choices + '（直接回车表示「跟随账户」）')
          const group = (await rl.question('输入分组名：')).trim()
          if (!state.user.key) continue
          const confirmed = (
            await rl.question(
              '会修改 ' +
                state.user.key.name +
                ' ' +
                state.user.key.mask +
                ' 并同步已接入工具。继续？[y/N] ',
            )
          )
            .trim()
            .toLowerCase()
          if (confirmed === 'y') {
            const switched = await actions.switch({ group, keyId: state.user.key.id })
            console.log('已切换到', switched.group || '跟随账户')
            for (const item of switched.results || []) console.log(item.name, item.message)
          }
          continue
        }
        const tool = state.tools[Number(selected) - 1]
        if (!tool) continue
        const op = (await rl.question('输入 接入 / 测试 / 恢复：')).trim()
        if (op === '测试') {
          console.log((await actions.test({ id: tool.id })).message)
          continue
        }
        if (!['接入', '恢复'].includes(op)) continue
        const verb = op === '恢复' ? 'restore' : 'apply'
        let model
        if (verb === 'apply') {
          if (!tool.models.length) {
            console.log('当前 Key 没有支持 ' + tool.name + ' 的可用模型')
            continue
          }
          console.log(tool.models.map((m, i) => i + 1 + '. ' + m.id).join('\n'))
          const pick = (await rl.question('选择模型序号，回车使用第一项：')).trim()
          const chosen = tool.models[Number(pick || 1) - 1]
          if (!chosen) {
            console.log('无效的模型序号')
            continue
          }
          model = chosen.id
        }
        const input = { id: tool.id, model }
        let result = await actions[verb](input)
        if (result.conflicts?.length) {
          input.decisions = {}
          for (const c of result.conflicts)
            input.decisions[c.id] =
              (await rl.question(c.field + ' 已改动，保留当前值？[Y/n] ')).trim().toLowerCase() ===
              'n'
                ? 'replace'
                : 'keep'
          result = await actions[verb](input)
        }
        console.log(result.applied ? '已完成' : '无需更改')
      } catch (e) {
        console.log(redactError(e))
      }
    }
  } finally {
    rl.close()
  }
}
