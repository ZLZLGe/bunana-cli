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

test('服务端返回 401 时 logout 仍清理本地会话，损坏的 session.json 重新配对可自愈', async (t) => {
  let logoutStatus = 401
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {
    }
    if (req.url.endsWith('exchange')) {
      return res.end(
        JSON.stringify({
          success: true,
          data: {
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            access_expires_at: Date.now() / 1000 + 600,
            api_key: { id: 9, key: 'sk-recovered' },
          },
        }),
      )
    }
    if (req.url.endsWith('logout')) {
      res.writeHead(logoutStatus)
      return res.end(JSON.stringify({ success: false, code: 'UNAUTHORIZED' }))
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-session-heal-'))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const ctx = context('http://127.0.0.1:' + server.address().port, home)
  const sessionFile = path.join(ctx.state, 'session.json')
  fs.mkdirSync(ctx.state, { recursive: true })
  fs.writeFileSync(sessionFile, '{corrupted json')
  const paired = await pair(ctx, 're-pair-code')
  assert.equal(paired.access_token, 'new-access')
  assert.equal(session(ctx).refresh_token, 'new-refresh')

  // 500 error preserves local session and rejects.
  logoutStatus = 500
  await assert.rejects(logout(ctx), /500/)
  assert.equal(fs.existsSync(sessionFile), true)

  // 401 (already revoked/expired server-side) still cleans up local session.json.
  logoutStatus = 401
  await logout(ctx)
  assert.equal(fs.existsSync(sessionFile), false)
})

test('pair 在 session.json 为符号链接或非常规文件时拒绝且不消耗授权码', async (t) => {
  let exchanges = 0
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {
    }
    if (req.url.endsWith('exchange')) exchanges++
    res.end(JSON.stringify({ success: true, data: {} }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-session-guard-'))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const ctx = context('http://127.0.0.1:' + server.address().port, home)
  fs.mkdirSync(ctx.state, { recursive: true })
  const sessionFile = path.join(ctx.state, 'session.json')
  // Directory at session.json must throw before calling /exchange.
  fs.mkdirSync(sessionFile)
  await assert.rejects(pair(ctx, 'unused-code-1'), /不是常规文件/)
  assert.equal(exchanges, 0)
  fs.rmdirSync(sessionFile)
  // Symlink at session.json inside preview dir must throw before calling /exchange.
  if (process.platform !== 'win32') {
    const outside = path.join(home, 'outside.json')
    fs.writeFileSync(outside, '{}')
    fs.symlinkSync(outside, sessionFile)
    await assert.rejects(pair(ctx, 'unused-code-2'), /符号链接/)
    assert.equal(exchanges, 0)
  }
})
