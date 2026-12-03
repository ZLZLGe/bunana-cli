import test from 'node:test'
import assert from 'node:assert/strict'
import { serve } from '../src/server.js'
import { headless } from '../src/terminal.js'
test('本机启动链接只用一次，刷新保留会话，保护站内操作，支持主动关闭', async (t) => {
  let applied = 0
  const s = await serve({
    overview: async () => ({ user: { key: '••••1234' } }),
    apply: async () => {
      applied++
      return { applied: true }
    },
    checkin: () => assert.fail('本地控制台不应执行签到'),
  })
  t.after(() => s.close())
  assert.equal(s.server.address().address, '127.0.0.1')
  const url = s.launch()
  const start = await fetch(url, { redirect: 'manual' })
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
  assert.equal((await fetch(s.origin + '/', { headers: { cookie } })).status, 200)
  const state = await (await fetch(s.origin + '/api/state', { headers: { cookie } })).json()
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
    (await fetch(s.origin + '/api/apply', { method: 'POST', headers, body: '{}' })).status,
    200,
  )
  assert.equal(applied, 1)
  assert.equal(
    (await fetch(s.origin + '/api/checkin', { method: 'POST', headers, body: '{}' })).status,
    404,
  )
  assert.equal(
    (await fetch(s.origin + '/api/close', { method: 'POST', headers, body: '{}' })).status,
    200,
  )
})
test('SSH 和无桌面走终端，WSL 和桌面使用浏览器', () => {
  assert.equal(headless('darwin', { SSH_CONNECTION: 'x' }), true)
  assert.equal(headless('linux', {}), true)
  assert.equal(headless('linux', { WSL_DISTRO_NAME: 'Ubuntu' }), false)
  assert.equal(headless('linux', { DISPLAY: ':1' }), false)
})
