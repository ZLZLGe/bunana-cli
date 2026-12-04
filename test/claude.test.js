import test from 'node:test'
import assert from 'node:assert/strict'
import { claude } from '../src/tools/claude.js'
import { document } from '../src/formats.js'
import { roundTrip } from './tool-fixture.js'
test('Claude 双文件：选择模型、分槽位、恢复旧认证及 MCP', async (t) => {
  await roundTrip(
    t,
    claude,
    [
      '{\n// preserve\n"env":{"ANTHROPIC_API_KEY":"old"},"enabledPlugins":{"p":true}}',
      '{"mcpServers":{"local":{}}}',
    ],
    { model: { id: 'claude-sonnet' }, models: [{ id: 'claude-sonnet' }, { id: 'claude-opus' }] },
    ([raw, profile]) => {
      const data = document('json', raw)
      assert.equal(data.env.ANTHROPIC_AUTH_TOKEN, 'sk-demo-test')
      assert.equal(data.env.ANTHROPIC_API_KEY, undefined)
      assert.equal(data.env.ANTHROPIC_BASE_URL, 'https://bananacode.online')
      assert.equal(data.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'claude-opus')
      assert.equal(data.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'claude-sonnet')
      assert.equal(data.enabledPlugins.p, true)
      assert.equal(document('json', profile).hasCompletedOnboarding, true)
      assert.match(raw, /preserve/)
    },
  )
})

test('Claude Code 槽位优先匹配所选模型，其次网关预设，最后选最高版本而非字典序最旧', () => {
  const ctx = { gateway: 'https://bananacode.online', home: '/tmp/claude-slot', env: {} }
  const models = [
    { id: 'claude-3-5-haiku-20241022' },
    { id: 'claude-haiku-4-5-20251001' },
    { id: 'claude-opus-4-1' },
    { id: 'claude-opus-4-6' },
    { id: 'claude-sonnet-4-20250514' },
    { id: 'claude-sonnet-4-5' },
  ]
  const pick = (model, preset) => {
    const specs = claude.files(ctx, { key: 'sk-demo-test', model: { id: model }, models, preset })
    assert.equal(specs[0].private, true)
    assert.equal(Boolean(specs[1].private), false)
    return Object.fromEntries(
      specs[0].fields.filter((f) => f.keys[0] === 'env').map((f) => [f.keys[1], f.set.value]),
    )
  }
  const latest = pick('claude-opus-4-6')
  assert.equal(latest.ANTHROPIC_DEFAULT_OPUS_MODEL, 'claude-opus-4-6')
  assert.equal(latest.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'claude-haiku-4-5-20251001')
  assert.equal(latest.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-4-5')

  const withPreset = pick('claude-opus-4-1', {
    default_haiku_model: 'claude-3-5-haiku-20241022',
    default_opus_model: 'claude-opus-4-6',
    default_sonnet_model: 'claude-sonnet-4-20250514',
  })
  // Selected model wins its own slot; preset wins other slots when available.
  assert.equal(withPreset.ANTHROPIC_DEFAULT_OPUS_MODEL, 'claude-opus-4-1')
  assert.equal(withPreset.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'claude-3-5-haiku-20241022')
  assert.equal(withPreset.ANTHROPIC_DEFAULT_SONNET_MODEL, 'claude-sonnet-4-20250514')
})
