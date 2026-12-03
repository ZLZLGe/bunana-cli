import test from 'node:test'
import assert from 'node:assert/strict'
import { roundTrip } from './tool-fixture.js'
import { opencode } from '../src/tools/opencode.js'
import { document } from '../src/formats.js'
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
