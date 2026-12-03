import version from '../src/version.cjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const site = process.env.PREVIEW_URL || 'http://127.0.0.1:41325'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(site)) throw Error('Local QA only')
const scratch = fs.mkdtempSync(path.resolve('.work/key-')),
  home = path.join(scratch, 'home')
fs.mkdirSync(home)
execFileSync('tar', [
  '-xzf',
  path.resolve(process.env.QA_ARCHIVE || `artifacts/bunana-${version}.tgz`),
  '-C',
  scratch,
])
const cli = (...args) =>
  execFileSync(
    process.execPath,
    [path.join(scratch, 'package/dist/bin/bunana.mjs'), '--local-preview=' + site, ...args],
    {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    },
  )
let access, id
async function api(route, method = 'GET', body) {
  const r = await fetch(site + route, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(access && { Authorization: 'Bearer ' + access }),
    },
    body: body && JSON.stringify(body),
  })
  const j = await r.json()
  if (!j.success) throw Error(j.code || 'QA API call failed: ' + route)
  return j.data
}
try {
  const signed = await api('/api/user/login', 'POST', {
    username: 'preview',
    password: process.env.PREVIEW_PASSWORD || 'BuNaNa-Preview-2026',
  })
  access = signed.access_token
  const name = 'cli-qa-' + randomUUID()
  await api('/api/token/', 'POST', {
    name,
    unlimited_quota: true,
    expired_time: -1,
    group: 'default',
  })
  const list = await api('/api/token/search?keyword=' + name)
  id = list.items.find((t) => t.name === name).id
  const issue = () => api('/api/client/auth/code', 'POST', { token_id: id })
  const first = await issue()
  const code = '--code=' + first.code
  assert.match(cli('status', code), /preview/)
  assert.throws(
    () => cli('status', code),
    (e) => e.stderr.includes('已使用'),
  )
  cli('apply', 'codex')
  const f = path.join(home, '.bunana-preview', new URL(site).port, '.codex/config.toml'),
    before = fs.readFileSync(f, 'utf8')
  await api('/api/token/?status_only=true', 'PUT', { id, status: 2 })
  const status = JSON.parse(cli('status', '--json'))
  assert.equal(status.usable, false)
  assert.ok(status.tools.every((t) => !t.models.length))
  assert.throws(
    () => cli('apply', 'codex'),
    (e) => e.stderr.includes('已停用'),
  )
  assert.equal(fs.readFileSync(f, 'utf8'), before)
  cli('restore', 'codex')
  assert.ok(!fs.existsSync(f))
  cli('logout')
  console.log(
    'PASS real gateway: selected QA key, consumed code, disabled key, original file preserved, offline recovery',
  )
} finally {
  if (id) await api('/api/token/' + id, 'DELETE')
  fs.rmSync(scratch, { force: true, recursive: true })
}
