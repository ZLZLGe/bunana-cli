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
