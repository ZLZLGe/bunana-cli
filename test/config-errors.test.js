import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { context } from '../src/storage.js'
import { configure, setting } from '../src/backups.js'
import { serve } from '../src/server.js'

test('TOML 的坏引号和重复表头在控制台与终端只显示安全提示', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-parse-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ctx = context(undefined, dir, {})
  const file = path.join(dir, '.codex/config.toml')
  const restore = () => configure(ctx, 'codex', [], { mode: 'restore' })
  await configure(ctx, 'codex', [
    { path: file, format: 'toml', fields: [setting('model', 'chosen')] },
  ])
  const local = await serve({ overview: () => ({}), restore })
  t.after(() => local.close())
  const boot = await fetch(local.launch(), { redirect: 'manual' })
  const cookie = boot.headers.get('set-cookie').split(';')[0]
  const state = await (await fetch(local.origin + '/api/state', { headers: { cookie } })).json()
  const secret = randomUUID()
  for (const raw of [
    'external = "' + secret,
    '[external]\ncredential="' + secret + '"\n[external]',
  ]) {
    fs.writeFileSync(file, raw)
    const cli = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'restore', 'codex'],
      { env: { ...process.env, HOME: dir, USERPROFILE: dir }, encoding: 'utf8' },
    )
    assert.equal(cli.status, 1)
    assert.match(cli.stderr, /TOML 配置格式有误/)
    assert.equal((cli.stdout + cli.stderr).includes(secret), false)
    const web = await fetch(local.origin + '/api/restore', {
      method: 'POST',
      headers: {
        cookie,
        Origin: local.origin,
        'content-type': 'application/json',
        'X-BuNaNa-CSRF': state.csrf,
      },
      body: '{}',
    })
    assert.equal(web.status, 400)
    const result = await web.text()
    assert.match(result, /TOML 配置格式有误/)
    assert.equal(result.includes(secret), false)
    assert.equal(fs.readFileSync(file, 'utf8'), raw)
  }
})
