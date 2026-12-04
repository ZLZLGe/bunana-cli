const $ = (id) => document.getElementById(id)
const el = (tag, text, cls) => {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (cls) node.className = cls
  return node
}
let state,
  working = false
const note = (text) => {
  const box = $('notice')
  if (box) box.textContent = text
}
async function api(verb, input = {}) {
  const res = await fetch(
    '/api/' + verb,
    verb === 'state'
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-BuNaNa-CSRF': state.csrf },
          body: JSON.stringify(input),
        },
  )
  const reply = await res.json().catch(() => ({}))
  if (!res.ok) throw Error(reply.message || '本地连接已关闭，请回到终端重新打开')
  return reply
}
function button(label, fn, cls) {
  const b = el('button', label, cls)
  b.type = 'button'
  b.addEventListener('click', () => run(fn))
  return b
}
async function run(fn) {
  if (working) return
  working = true
  const main = document.querySelector('main')
  main.inert = true
  main.setAttribute('aria-busy', 'true')
  try {
    await fn()
  } catch (e) {
    note(e.message)
  } finally {
    working = false
    main.inert = false
    main.setAttribute('aria-busy', 'false')
  }
}
function confirmAction(title, nodes) {
  const dialog = $('dialog')
  $('title').textContent = title
  $('body').replaceChildren(...nodes)
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true })
    dialog.returnValue = 'cancel'
    dialog.showModal()
  })
}
function select(items, selected, label) {
  const sel = el('select')
  sel.setAttribute('aria-label', label)
  for (const [val, title] of items) {
    const opt = el('option', title)
    opt.value = val
    sel.append(opt)
  }
  if (items.some(([v]) => v === selected)) sel.value = selected
  return sel
}
async function config(verb, t, model) {
  const input = { id: t.id, model }
  let res = await api(verb, input)
  if (res.conflicts?.length) {
    const choices = res.conflicts.map((c) => {
      const s = select(
        [
          ['keep', '保留我改过的值'],
          ['replace', verb === 'restore' ? '恢复接入前的值' : '使用 BuNaNa 配置'],
        ],
        'keep',
        c.field,
      )
      const box = el('label', c.field + ' ')
      box.append(s)
      return { id: c.id, s, box }
    })
    if (
      !(await confirmAction(
        '这些字段在接入后改过',
        choices.map((c) => c.box),
      ))
    )
      return
    input.decisions = Object.fromEntries(choices.map((c) => [c.id, c.s.value]))
    res = await api(verb, input)
  }
  await reload()
  note(t.name + ' · ' + (res.applied ? (verb === 'restore' ? '已恢复' : '已接入') : '无需更改'))
}
function draw() {
  const a = $('account'),
    u = state.user,
    key = u.key
  a.replaceChildren()
  const metric = (name, val, cls) => {
    const box = el('div')
    box.append(el('small', name), el('strong', val, cls))
    return box
  }
  const group = select(
    [['', '跟随账户'], ...state.groups.filter(Boolean).map((g) => [g, g])],
    key?.group,
    'Key 分组',
  )
  const change = button('切换分组', async () => {
    if (!key) return
    const msg =
      '将把 ' +
      key.name +
      '（' +
      key.mask +
      '）切换到「' +
      (group.value || '跟随账户') +
      '」。这把 Key 的其他调用也会使用新分组。'
    if (!(await confirmAction('切换这把 Key 的分组？', [el('p', msg)]))) return
    const result = await api('switch', { group: group.value, keyId: key.id })
    await reload()
    note(['分组已切换', ...result.results.map((r) => r.name + ' · ' + r.message)].join('\n'))
  })
  change.disabled = !state.usable
  const topup = el('a', '充值', 'button')
  topup.href = state.topup
  topup.target = '_blank'
  topup.rel = 'noopener noreferrer'
  a.append(
    metric('当前账户', u.username),
    metric(
      '可用余额',
      Number(u.balance).toLocaleString('zh-CN', { maximumFractionDigits: 6 }),
      'amount',
    ),
    metric('绑定 Key', key ? key.name + ' ' + key.mask : '暂无可用 Key'),
    group,
    change,
    topup,
  )
  $('cards').replaceChildren(
    ...state.tools.map((t) => {
      const card = el('article', undefined, 'card'),
        title = el('div', undefined, 'title')
      title.append(
        el('h2', t.name),
        el(
          'span',
          t.interrupted ? '上次配置中断，可恢复' : t.active ? '已接入' : '未接入',
          'status ' + (t.active ? 'on' : ''),
        ),
      )
      const label = el('label', '模型'),
        models = select(
          t.models.map((m) => [m.id, m.id]),
          t.managed?.model,
          t.name + ' 模型',
        )
      if (!models.options.length) models.append(el('option', '当前 Key 没有兼容模型'))
      label.append(models)
      const actions = el('div', undefined, 'row')
      const apply = button(
        t.active ? '同步配置' : '接入',
        () => config('apply', t, models.value),
        'primary',
      )
      apply.disabled = !state.usable || !t.models.length
      const test = button('测试', async () => {
        note('正在向网关发送测试请求…')
        note((await api('test', { id: t.id })).message)
      })
      test.disabled = !t.active || !state.usable
      const restore = button('恢复', () => config('restore', t))
      restore.disabled = !t.active
      actions.append(apply, test, restore)
      card.append(
        title,
        el('small', t.version ? '已安装 · ' + t.version : '未检测到安装'),
        ...(t.hint ? [el('small', t.hint)] : []),
        ...(t.wslHint ? [el('small', t.wslHint, 'wsl-note')] : []),
        ...t.paths.map((p) => el('div', p, 'paths')),
        label,
        actions,
      )
      return card
    }),
  )
}
async function reload() {
  state = await api('state')
  draw()
}
let closed = false,
  disconnected = false,
  pinging = false
async function ping() {
  if (!state || closed || pinging) return
  pinging = true
  try {
    await api('ping')
    if (closed) return
    if (disconnected) {
      disconnected = false
      note('')
    }
  } catch {
    if (closed) return
    disconnected = true
    note('本地控制台连接已断开或服务已关闭，请回到终端按 o 重新打开，或重新运行 bunana。')
  } finally {
    pinging = false
  }
}
$('close').onclick = () =>
  run(async () => {
    if (await confirmAction('关闭本地控制台？', [el('p', '工具配置将继续生效。')])) {
      await api('close')
      closed = true
      clearInterval(heartbeat)
      document.querySelector('main').replaceChildren(el('h1', '控制台已关闭'))
      $('close').disabled = true
    }
  })
$('doctor').onclick = () =>
  run(async () => {
    const r = await api('diagnose')
    $('report').textContent = r.report
    $('report').hidden = false
    $('copy').hidden = false
  })
$('copy').onclick = () =>
  run(async () => {
    await navigator.clipboard.writeText($('report').textContent)
    note('已复制脱敏报告')
  })
const heartbeat = setInterval(ping, 30000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) ping()
})
window.addEventListener('focus', () => {
  ping()
})
reload()
  .then(() => note(state.preview ? '本地试用 · 本次配置写入隔离目录。' : ''))
  .catch((e) => note(e.message))
