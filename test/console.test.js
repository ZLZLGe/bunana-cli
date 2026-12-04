import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { serve } from '../src/server.js'
import { headless, openCommands, openURL, parseArgs } from '../src/terminal.js'
import { context, jsonText, writeText } from '../src/storage.js'
import { workspace } from '../src/workspace.js'
test('本机启动链接只用一次，刷新保留会话，保护站内操作，拒绝 same-site，支持主动关闭', async (t) => {
  let applied = 0
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sigvalue999'
  const s = await serve({
    overview: async () => ({ user: { key: '••••1234' } }),
    apply: async () => {
      applied++
      return { applied: true }
    },
    test: async () => {
      throw Error('upstream error ' + jwt)
    },
    checkin: () => assert.fail('本地控制台不应执行签到'),
    logout: () => assert.fail('本地控制台不应开放 logout 接口'),
  })
  t.after(() => s.close())
  assert.equal(s.server.address().address, '127.0.0.1')
  const url = s.launch()
  const start = await fetch(url, { redirect: 'manual', headers: { 'Sec-Fetch-Site': 'none' } })
  assert.equal(start.status, 302)
  const set = start.headers.get('set-cookie')
  assert.match(set, /HttpOnly/)
  assert.match(set, /SameSite=Strict/)
  const cookie = set.split(';')[0]
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 403)
  const reopened = s.launch()
  assert.equal((await fetch(reopened, { headers: { cookie }, redirect: 'manual' })).status, 302)
  assert.equal((await fetch(reopened, { redirect: 'manual' })).status, 403)
  assert.equal((await fetch(s.origin + '/api/state')).status, 401)
  assert.equal(
    (
      await fetch(s.origin + '/api/state', {
        headers: { cookie, 'Sec-Fetch-Site': 'same-site' },
      })
    ).status,
    403,
  )
  assert.equal(
    (await fetch(s.origin + '/', { headers: { cookie, 'Sec-Fetch-Site': 'none' } })).status,
    200,
  )
  const state = await (
    await fetch(s.origin + '/api/state', {
      headers: { cookie, 'Sec-Fetch-Site': 'same-origin' },
    })
  ).json()
  const headers = {
    Cookie: cookie,
    Origin: s.origin,
    'Content-Type': 'application/json',
    'X-BuNaNa-CSRF': state.csrf,
  }
  for (const override of [
    { Origin: 'https://other.invalid' },
    { 'X-BuNaNa-CSRF': 'bad' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Sec-Fetch-Site': 'same-site' },
  ])
    assert.equal(
      (
        await fetch(s.origin + '/api/apply', {
          method: 'POST',
          headers: { ...headers, ...override },
          body: '{}',
        })
      ).status,
      403,
    )
  assert.equal(applied, 0)
  assert.equal(
    (
      await fetch(s.origin + '/api/apply', {
        method: 'POST',
        headers: { ...headers, 'Sec-Fetch-Site': 'same-origin' },
        body: '{}',
      })
    ).status,
    200,
  )
  assert.equal(applied, 1)
  const errRes = await fetch(s.origin + '/api/test', {
    method: 'POST',
    headers,
    body: '{}',
  })
  assert.equal(errRes.status, 400)
  const errBody = await errRes.json()
  assert.equal(errBody.message.includes('eyJhbGci'), false)
  assert.match(errBody.message, /\[已隐藏\]/)
  for (const blocked of ['/api/checkin', '/api/logout'])
    assert.equal(
      (await fetch(s.origin + blocked, { method: 'POST', headers, body: '{}' })).status,
      404,
    )
  assert.equal(
    (await fetch(s.origin + '/api/close', { method: 'POST', headers, body: '{}' })).status,
    200,
  )
})
test('SSH（含 SSH_CLIENT）和无桌面走终端，WSL 和桌面使用浏览器，参数解析支持空格形式', () => {
  assert.equal(headless('darwin', { SSH_CONNECTION: 'x' }), true)
  assert.equal(headless('darwin', { SSH_CLIENT: '1.2.3.4 55 22' }), true)
  assert.equal(headless('linux', {}), true)
  assert.equal(headless('linux', { WSL_DISTRO_NAME: 'Ubuntu' }), false)
  assert.equal(headless('linux', { DISPLAY: ':1' }), false)

  const parsed = parseArgs(['--code', 'abc123', 'apply', 'claude', '--model', 'claude-opus-4-6'])
  assert.deepEqual(parsed.words, ['apply', 'claude'])
  assert.equal(parsed.flag('code'), 'abc123')
  assert.equal(parsed.flag('model'), 'claude-opus-4-6')
  const eqParsed = parseArgs(['status', '--json', '--local-preview=http://127.0.0.1:8080'])
  assert.deepEqual(eqParsed.words, ['status'])
  assert.equal(eqParsed.has('json'), true)
  assert.equal(eqParsed.flag('local-preview'), 'http://127.0.0.1:8080')
})
test('openURL 在 WSL 依次回退并接受 explorer.exe 退出码 1，xdg-open 阻塞时快速返回，Windows 回退 PowerShell', async () => {
  const url = 'http://127.0.0.1:9999/?token=abc'
  const wslCmds = openCommands(url, 'linux', { WSL_DISTRO_NAME: 'Ubuntu' })
  assert.deepEqual(
    wslCmds.map((c) => c.exe),
    ['wslview', 'powershell.exe', 'explorer.exe'],
  )
  // PowerShell 5.1 smart quotes & single quotes are normalized/escaped safely with -FilePath.
  const tricky = "http://127.0.0.1:9999/p'q?a=';calc&b=\u2019\u2018\u201a\u201b;whoami"
  const [rundllCmd, psCmd] = openCommands(tricky, 'win32', {})
  assert.equal(rundllCmd.args[1], new URL(tricky).href)
  assert.equal(psCmd.exe, 'powershell.exe')
  const psScript = psCmd.args[3]
  assert.match(psScript, /^Start-Process -FilePath 'http:\/\/127\.0\.0\.1:9999\/p''q\?.*'$/)
  assert.equal(/[\u2018\u2019\u201a\u201b]/.test(psScript), false)
  assert.equal(/[^\x20-\x7e]/.test(psScript), false)
  assert.match(psScript, /a=%27;calc/)
  assert.throws(() => openCommands('file:///etc/passwd', 'win32', {}), /链接格式错误/)
  // WSL: wslview ENOENT -> powershell.exe fails -> explorer.exe exits with code 1 (treated as success)
  const tried = []
  const okWsl = await openURL(url, {
    platform: 'linux',
    env: { WSL_DISTRO_NAME: 'Ubuntu' },
    launcher: (exe, args, opts) => {
      tried.push({ exe, args, opts })
      const proc = new EventEmitter()
      proc.unref = () => {}
      queueMicrotask(() => {
        if (exe === 'wslview') proc.emit('error', Object.assign(Error('ENOENT'), { code: 'ENOENT' }))
        else if (exe === 'powershell.exe') proc.emit('exit', 1)
        else proc.emit('exit', 1) // explorer.exe exit 1
      })
      return proc
    },
  })
  assert.equal(okWsl, true)
  assert.deepEqual(
    tried.map((x) => x.exe),
    ['wslview', 'powershell.exe', 'explorer.exe'],
  )
  assert.equal(tried[0].opts.detached, true)

  // Linux: hanging xdg-open resolves after timeoutMs without blocking forever.
  let unrefed = false
  const okHang = await openURL(url, {
    platform: 'linux',
    env: { DISPLAY: ':0' },
    timeoutMs: 30,
    launcher: () => {
      const proc = new EventEmitter()
      proc.unref = () => {
        unrefed = true
      }
      return proc
    },
  })
  assert.equal(okHang, true)
  assert.equal(unrefed, true)

  // Windows: rundll32 blocked -> falls back to powershell.exe Start-Process
  const winTried = []
  const okWin = await openURL(url, {
    platform: 'win32',
    env: {},
    launcher: (exe) => {
      winTried.push(exe)
      const proc = new EventEmitter()
      proc.unref = () => {}
      queueMicrotask(() => proc.emit('exit', exe === 'rundll32.exe' ? 1 : 0))
      return proc
    },
  })
  assert.equal(okWin, true)
  assert.deepEqual(winTried, ['rundll32.exe', 'powershell.exe'])
})
test('WSL 环境下 overview 在桌面客户端卡片返回 WSL 路径提示', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-wsl-overview-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = { ...context(undefined, home, { WSL_DISTRO_NAME: 'Ubuntu' }), platform: 'linux' }
  await writeText(
    path.join(ctx.state, 'session.json'),
    jsonText({ gateway: ctx.gateway, api_key: { id: 1, key: 'sk-test' } }),
    { private: true },
  )
  const ws = workspace(ctx, {
    version: async () => null,
    getSession: () => ({ api_key: { id: 1, key: 'sk-test' } }),
    getBootstrap: async () => ({
      user: { id: 1, username: 'u', group: 'g', quota: 10 },
      site: { quota_per_unit: 1 },
      tokens: [{ id: 1, name: 'k', status: 1, expired_time: -1, unlimited_quota: true, group: 'g' }],
      catalog: { usable_group: { g: 'G' }, models: [] },
    }),
  })
  const state = await ws.overview()
  assert.equal(state.wsl, true)
  const byId = Object.fromEntries(state.tools.map((x) => [x.id, x]))
  assert.match(byId['claude-desktop'].wslHint, /WSL/)
  assert.match(byId.codex.wslHint, /WSL/)
  assert.equal(byId.claude.wslHint, null)
})
