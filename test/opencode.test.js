import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { roundTrip } from './tool-fixture.js'
import { opencode } from '../src/tools/opencode.js'
import { document } from '../src/formats.js'
import { context } from '../src/storage.js'
for (const major of [1, 2])
  test('OpenCode V' + major + ' 保留插件和自定义供应商，四种协议以自己的路径接入', async (t) => {
    const group = major === 1 ? 'provider' : 'providers'
    const original =
      '{\n // plugin\n "' + group + '":{"mine":{"name":"My provider"}},"model":"mine/original"\n}\n'
    const models = opencode.protocols.map((protocol) => ({ id: protocol + '-model', protocol }))
    await roundTrip(
      t,
      opencode,
      [original],
      { model: models[0], models, version: major + '.1.0' },
      ([raw]) => {
        const cfg = document('json', raw)
        assert.equal(cfg[group].mine.name, 'My provider')
        assert.match(raw, /plugin/)
        const name = major === 1 ? 'options' : 'settings'
        assert.equal(cfg[group]['bunana-gemini'][name].baseURL, 'https://bananacode.online/v1beta')
        assert.equal(cfg[group]['bunana-claude'][name].baseURL, 'https://bananacode.online/v1')
        assert.equal(
          cfg[group]['bunana-responses'][major === 1 ? 'npm' : 'package'],
          major === 1 ? '@ai-sdk/openai' : '@opencode/ai/providers/openai/responses',
        )
        assert.equal(cfg.model, 'bunana-claude/anthropic-model')
      },
    )
  })

test('OpenCode 支持预安装与 0.x 版本、遵循 OPENCODE_CONFIG_DIR、对称防护 V1/V2 冲突', async (t) => {
  const models = [{ id: 'claude-sonnet-4-5', protocol: 'anthropic' }]
  for (const version of [null, '0.15.2']) {
    await roundTrip(t, opencode, [null], { model: models[0], models, version }, ([raw]) => {
      const cfg = document('json', raw)
      assert.equal(cfg.provider['bunana-claude'].npm, '@ai-sdk/anthropic')
      assert.equal(cfg.model, 'bunana-claude/claude-sonnet-4-5')
    })
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-oc-dir-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const customDir = path.join(home, 'custom-opencode')
  const ctx = context(undefined, home, { OPENCODE_CONFIG_DIR: customDir })
  assert.equal(opencode.paths(ctx)[0], path.join(customDir, 'opencode.jsonc'))
  fs.mkdirSync(customDir, { recursive: true })
  const file = opencode.paths(ctx)[0]
  fs.writeFileSync(file, JSON.stringify({ provider: { mine: {} } }))
  assert.throws(
    () => opencode.files(ctx, { key: 'sk-demo', model: models[0], models, version: '2.0.0' }),
    /V1/,
  )
  fs.writeFileSync(file, JSON.stringify({ providers: { mine: {} } }))
  assert.throws(
    () => opencode.files(ctx, { key: 'sk-demo', model: models[0], models, version: '1.0.0' }),
    /V2/,
  )
})
