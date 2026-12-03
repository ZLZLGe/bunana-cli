import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { context } from '../src/storage.js'
import { modelsFor } from '../src/catalog.js'
import { workspace } from '../src/workspace.js'
export function example() {
  const token = { id: 11, status: 1, expired_time: -1, unlimited_quota: true, group: 'a' }
  const data = {
    user: { id: 2, group: 'a' },
    tokens: [token],
    catalog: {
      usable_group: { a: 'A', b: 'B', auto: 'auto' },
      group_order: ['a', 'b', 'auto'],
      auto_groups: ['a', 'b'],
      models: [
        { model_name: 'claude-a', enable_groups: ['a'], supported_endpoint_types: ['anthropic'] },
        {
          model_name: 'gpt-b',
          enable_groups: ['b'],
          supported_endpoint_types: ['openai-response'],
        },
        {
          model_name: 'gpt-image',
          enable_groups: ['all'],
          supported_endpoint_types: ['openai-response'],
        },
      ],
    },
  }
  return { data, token }
}
test('Key 的自动分组、模型白名单、失效、协议及非聊天排除', () => {
  const { data, token } = example()
  token.group = 'auto'
  token.auto_groups = ['a', 'unavailable']
  assert.deepEqual(modelsFor('codex', data, token), [])
  assert.equal(modelsFor('claude', data, token)[0].id, 'claude-a')
  token.model_limits_enabled = true
  token.model_limits = ['gpt-b']
  assert.deepEqual(modelsFor('claude', data, token), [])
  token.auto_groups = []
  assert.equal(modelsFor('codex', data, token)[0].id, 'gpt-b')
  token.status = 2
  assert.deepEqual(modelsFor('codex', data, token), [])
})
test('切换只修改确认的 Key 和已接入工具，模型缺失保留原文件，再次同步可恢复', async (t) => {
  const { data, token } = example(),
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-switch-'))
  t.after(() => fs.rmSync(home, { force: true, recursive: true }))
  const ctx = context(undefined, home, {})
  let patches = 0
  const ws = workspace(ctx, {
    getBootstrap: async () => data,
    getSession: () => ({ api_key: { id: 11, key: 'sk-local' } }),
    version: async () => null,
    call: async (c, route, { body }) => {
      assert.equal(route, '/api/client/tokens/11/group')
      assert.deepEqual(Object.keys(body), ['group'])
      patches++
      token.group = body.group
    },
  })
  await ws.apply('claude')
  const file = path.join(home, '.claude/settings.json'),
    before = fs.readFileSync(file, 'utf8')
  await assert.rejects(ws.switchGroup('b', 12), /重新确认/)
  assert.equal(patches, 0)
  const res = await ws.switchGroup('b', 11)
  assert.equal(res.results.length, 1)
  assert.match(res.results[0].message, /保留/)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  assert.equal(fs.existsSync(path.join(home, '.codex/config.toml')), false)
  await ws.apply('codex')
  await ws.switchGroup('a', 11)
  token.status = 2
  await assert.rejects(ws.apply('claude'), /停用/)
})
