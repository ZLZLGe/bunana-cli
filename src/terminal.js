import { spawn } from 'node:child_process'
import readline from 'node:readline/promises'
export function headless(platform = process.platform, env = process.env) {
  if (env.SSH_CONNECTION || env.SSH_TTY) return true
  return platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY && !env.WSL_DISTRO_NAME
}
export async function openURL(url) {
  if (!/^https?:$/.test(new URL(url).protocol)) throw Error('链接格式错误')
  const commands =
    process.platform === 'win32'
      ? [['rundll32.exe', 'url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? [['open', url]]
        : process.env.WSL_DISTRO_NAME
          ? [
              ['wslview', url],
              ['explorer.exe', url],
            ]
          : [['xdg-open', url]]
  for (const [exe, ...args] of commands) {
    try {
      await new Promise((resolve, reject) => {
        const proc = spawn(exe, args, { stdio: 'ignore', windowsHide: true })
        proc.once('error', reject)
        proc.once('exit', (code) => (code === 0 ? resolve() : reject(Error('浏览器未打开'))))
      })
      return
    } catch {}
  }
  console.log('请用浏览器打开', url)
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
            t.paths.join('，'),
        ),
      )
      const selected = (
        await rl.question('输入工具序号，或输入 分组 / 签到 / 充值 / 诊断 / 退出：')
      ).trim()
      if (selected === '退出' || selected === 'q' || !selected) return
      try {
        if (selected === '充值') {
          console.log(state.topup)
          continue
        }
        if (selected === '诊断') {
          console.log((await actions.diagnose({})).report)
          continue
        }
        if (selected === '签到') {
          const r = await actions.checkin({})
          console.log(r.url || r.message)
          continue
        }
        if (selected === '分组') {
          console.log(state.groups.join('，'))
          const group = await rl.question('输入分组名：')
          if (!state.user.key) continue
          if (
            (await rl.question(
              '会修改 ' +
                state.user.key.name +
                ' ' +
                state.user.key.mask +
                ' 并同步已接入工具。继续？[y/N] ',
            )) === 'y'
          )
            console.log(await actions.switch({ group, keyId: state.user.key.id }))
          continue
        }
        const tool = state.tools[Number(selected) - 1]
        if (!tool) continue
        const op = await rl.question('输入 接入 / 测试 / 恢复：')
        if (op === '测试') {
          console.log((await actions.test({ id: tool.id })).message)
          continue
        }
        if (!['接入', '恢复'].includes(op)) continue
        const verb = op === '恢复' ? 'restore' : 'apply'
        let model
        if (verb === 'apply') {
          console.log(tool.models.map((m, i) => i + 1 + '. ' + m.id).join('\n'))
          model =
            tool.models[Number((await rl.question('选择模型序号，回车使用第一项：')) || 1) - 1]?.id
        }
        const input = { id: tool.id, model }
        let result = await actions[verb](input)
        if (result.conflicts?.length) {
          input.decisions = {}
          for (const c of result.conflicts)
            input.decisions[c.id] =
              (await rl.question(c.field + ' 已改动，保留当前值？[Y/n] ')) === 'n'
                ? 'replace'
                : 'keep'
          result = await actions[verb](input)
        }
        console.log(result.applied ? '已完成' : '无需更改')
      } catch (e) {
        console.log(e.message)
      }
    }
  } finally {
    rl.close()
  }
}
