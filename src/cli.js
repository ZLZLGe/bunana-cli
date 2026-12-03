#!/usr/bin/env node
import version from './version.cjs'
import { context, locked } from './storage.js'
import { logout, pair, refresh } from './session.js'
import { workspace } from './workspace.js'
import { diagnose } from './doctor.js'
import { testTool } from './probe.js'
import { serve } from './server.js'
import { headless, openURL, wizard } from './terminal.js'
import { tools } from './catalog.js'

const args = process.argv.slice(2)
const flag = (name) => args.find((a) => a.startsWith('--' + name + '='))?.slice(name.length + 3)
const words = args.filter((a) => !a.startsWith('-'))
const help =
  'bunana [--code=授权码] [--web | --terminal]\nstatus · refresh · apply 工具 [--model=模型] · test 工具 · restore 工具 [--keep|--replace] · switch 分组 --confirm-key=编号 · doctor · checkin · logout [--restore]'
async function main() {
  if (args.includes('--help') || words[0] === 'help') return console.log(help)
  if (args.includes('--version')) return console.log(version)
  const ctx = context(flag('local-preview')),
    ws = workspace(ctx)
  const restoreChoice = args.includes('--keep')
    ? { all: 'keep' }
    : args.includes('--replace')
      ? { all: 'replace' }
      : {}
  if (flag('code')) await locked(ctx, 'actions', () => pair(ctx, flag('code')))
  const actions = {
    overview: ws.overview,
    apply: ({ id, model, decisions }) => ws.apply(id, model, decisions),
    restore: ({ id, decisions }) => ws.restore(id, decisions),
    switch: ({ group, keyId }) => ws.switchGroup(group, keyId),
    test: ({ id }) => testTool(ctx, id),
    diagnose: () => diagnose(ctx),
    checkin: ws.checkin,
  }
  const [cmd, id] = words
  if (cmd === 'logout') {
    if (args.includes('--restore')) {
      for (const name of Object.keys(tools)) {
        const r = await ws.restore(name, restoreChoice)
        if (r.conflicts.length)
          throw Error('恢复冲突：请先运行 restore ' + name + ' 并选择 --keep 或 --replace')
      }
    }
    await locked(ctx, 'actions', () => logout(ctx))
    return console.log('已退出 BuNaNa 账号')
  }
  if (cmd === 'doctor') return console.log(diagnose(ctx).report)
  if (cmd === 'refresh') {
    await refresh(ctx)
    return console.log('登录已刷新')
  }
  if (cmd === 'restore' || cmd === 'apply') {
    const ids = id === 'all' && cmd === 'restore' ? Object.keys(tools) : [id]
    for (const name of ids) {
      const r =
        cmd === 'restore'
          ? await ws.restore(name, restoreChoice, flag('snapshot'), flag('snapshot-dir'))
          : await ws.apply(name, flag('model'), restoreChoice)
      if (r.conflicts.length)
        throw Error(
          '存在手动修改：' +
            r.conflicts.map((c) => c.field).join('、') +
            '。用 --keep 保留或 --replace 覆盖。',
        )
      console.log(name, r.applied ? '已完成' : '无需更改')
    }
    return
  }
  if (cmd === 'switch') {
    const r = await ws.switchGroup(id, Number(flag('confirm-key')))
    console.log('已切换到', r.group)
    for (const x of r.results) console.log(x.name, x.message)
    return
  }
  if (cmd === 'test') return console.log((await testTool(ctx, id)).message)
  if (cmd === 'checkin') {
    const r = await ws.checkin()
    if (r.url) {
      console.log(r.url)
      if (!headless()) await openURL(r.url)
    } else console.log(r.message)
    return
  }
  const state = await ws.overview()
  if (cmd === 'status') {
    const k = state.user.key
    if (args.includes('--json')) return console.log(JSON.stringify(state))
    console.log(
      state.user.username,
      '余额',
      state.user.balance,
      'Key',
      k ? k.name + ' ' + k.mask + ' (#' + k.id + ')' : '无',
    )
    for (const t of state.tools)
      console.log(t.name, t.active ? '已接入' : '未接入', t.version || '未检测到安装')
    return
  }
  if (cmd) throw Error(help)
  if (args.includes('--terminal') || (!args.includes('--web') && headless())) {
    if (!process.stdin.isTTY)
      return console.log(
        '无交互终端。使用 status 查看账号，或使用 apply、restore。需要浏览器时加 --web。',
      )
    return wizard(actions, ctx)
  }
  const local = await serve(actions)
  const launch = async () => {
    const url = local.launch()
    console.log('本地控制台 ' + url)
    if (!args.includes('--no-open')) await openURL(url)
  }
  await launch()
  if (process.stdin.isTTY) {
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (s) => {
      if (s.trim() === 'o') launch().catch((e) => console.error(e.message))
    })
    local.server.once('close', () => process.stdin.pause())
  }
  process.once('SIGINT', () => local.close())
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
