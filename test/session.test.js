import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { context } from '../src/storage.js'
import { pair, bootstrap, refresh, logout, session, account } from '../src/session.js'

test('一次配对，拒绝过期和重复兑换，并发刷新，脱敏状态，服务端退出', async (t) => {
  const used = new Set(['expired'])
  let rotations = 0,
    revoked = false
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    const arg = JSON.parse(body || '{}')
    let data
    if (req.url.endsWith('exchange')) {
      if (used.has(arg.code)) {
        res.writeHead(401)
        return res.end(JSON.stringify({ code: 'CLIENT_SETUP_CODE_INVALID' }))
      }
      used.add(arg.code)
      data = {
        access_token: 'test-access',
        refresh_token: 'test-refresh',
        access_expires_at: 1,
        api_key: { id: 8, key: 'sk-secret-marker' },
      }
    } else if (req.url.endsWith('refresh')) {
      rotations++
      data = {
        access_token: 'rotated',
        refresh_token: 'rotated-refresh',
        access_expires_at: Date.now() / 1000 + 600,
      }
    } else if (req.url.endsWith('logout')) {
      assert.equal(arg.refresh_token, 'rotated-refresh')
      revoked = true
      data = {}
    } else {
      assert.equal(req.headers.authorization, 'Bearer rotated')
      data = {
        user: { username: 'demo', quota: 15 },
        site: { quota_per_unit: 5 },
        tokens: [{ id: 8, name: 'test-key', group: 'demo' }],
      }
    }
    res.end(JSON.stringify({ success: true, data }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-session-'))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const ctx = context('http://127.0.0.1:' + server.address().port, home)
  await assert.rejects(pair(ctx, 'expired'), /重新生成/)
  await pair(ctx, 'fresh')
  await assert.rejects(pair(ctx, 'fresh'), /重新生成/)
  const data = await Promise.all([bootstrap(ctx), bootstrap(ctx)])
  assert.equal(rotations, 1)
  assert.deepEqual(account(ctx, data[0]), {
    username: 'demo',
    balance: 3,
    key: { id: 8, name: 'test-key', mask: '••••rker', group: 'demo' },
  })
  if (process.platform !== 'win32')
    assert.equal(fs.statSync(path.join(ctx.state, 'session.json')).mode & 0o777, 0o600)
  await refresh(ctx)
  assert.equal(rotations, 2)
  await logout(ctx)
  assert.equal(revoked, true)
  assert.throws(() => session(ctx), /配对/)
})
test('预览限定本机并隔离个人配置', () => {
  assert.throws(() => context('https://example.com'))
  assert.throws(() => context('http://127.0.0.1:12/path'))
  assert.deepEqual(
    context('http://127.0.0.1:12345', '/home/example', { CODEX_HOME: 'personal' }).env,
    {},
  )
})
