import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { roundTrip } from './tool-fixture.js'
import { codex } from '../src/tools/codex.js'
import { document } from '../src/formats.js'
test('Codex 沿用 Responses 配置、清理互斥鉴权、保留其他供应商和 MCP', async (t) => {
  const original =
    '# user comment\r\nmodel = "my-model"\r\nmodel_catalog_json = "/my/other-provider-models.json"\r\n[model_providers.other]\r\nname="personal"\r\n[model_providers.bananacode]\r\nenv_key="OLD_KEY"\r\n[model_providers.bananacode.auth]\r\ncommand="ask"\r\n[mcp_servers.my_tool]\r\ncommand="local"\r\n'
  await roundTrip(
    t,
    codex,
    [original, null],
    {
      model: { id: 'gpt-5-codex' },
      models: [{ id: 'my-alias' }, { id: 'gpt-5-codex' }],
      bundled: [{ slug: 'gpt-5-codex', base_instructions: 'Native test', context_window: 64000 }],
    },
    ([raw, list], [f, catalog]) => {
      const d = document('toml', raw)
      assert.equal(d.model_provider, 'bananacode')
      assert.equal(d.model, 'gpt-5-codex')
      assert.equal(d.model_catalog_json, catalog)
      const { models } = JSON.parse(list)
      assert.deepEqual(
        models.map((m) => m.slug),
        ['gpt-5-codex', 'my-alias'],
      )
      assert.equal(models[0].context_window, 64000)
      assert.equal(models[1].context_window, undefined)
      assert.equal(models[1].visibility, 'list')
      assert.ok(!list.includes('sk-demo-test'))
      assert.equal(d.model_providers.bananacode.base_url, 'https://bananacode.online/v1')
      assert.equal(d.model_providers.bananacode.wire_api, 'responses')
      assert.equal(d.model_providers.bananacode.auth, undefined)
      assert.equal(d.model_providers.bananacode.env_key, undefined)
      assert.equal(d.model_providers.other.name, 'personal')
      assert.equal(d.mcp_servers.my_tool.command, 'local')
      assert.match(raw, /# user comment/)
      assert.equal(fs.existsSync(path.join(path.dirname(f), 'auth.json')), false)
    },
  )
})
