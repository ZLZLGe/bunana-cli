import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { roundTrip } from './tool-fixture.js'
import { codex } from '../src/tools/codex.js'
import { document } from '../src/formats.js'
import { codexBundledCandidates, isolatedEnv, parseAppxPackage } from '../src/detect.js'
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

test('Windows MS Store Codex 解析 Version 与 InstallLocation 并探测内置 codex.exe', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-codex-win-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const installLocation = path.join(root, 'WindowsApps', 'OpenAI.Codex_1.2.3')
  const storeExe = path.join(installLocation, 'app', 'resources', 'codex.exe')
  fs.mkdirSync(path.dirname(storeExe), { recursive: true })
  fs.writeFileSync(storeExe, '')

  const local = path.join(root, 'AppData', 'Local')
  const oldBin = path.join(local, 'OpenAI', 'Codex', 'bin', '0.9.0', 'codex.exe')
  const newBin = path.join(local, 'OpenAI', 'Codex', 'bin', '0.10.0', 'codex.exe')
  for (const exe of [oldBin, newBin]) {
    fs.mkdirSync(path.dirname(exe), { recursive: true })
    fs.writeFileSync(exe, '')
  }

  const parsed = parseAppxPackage(
    JSON.stringify({ Version: '1.2.3.0', InstallLocation: installLocation }),
  )
  assert.deepEqual(parsed, { version: '1.2.3.0', installLocation })
  assert.equal(parseAppxPackage(''), null)

  const candidates = codexBundledCandidates(
    { home: root, env: { LOCALAPPDATA: local } },
    parsed,
    'win32',
    path.posix,
  )
  assert.deepEqual(candidates, [storeExe, newBin, oldBin, 'codex'])

  const env = isolatedEnv(root, {
    PATH: 'C:\\Windows',
    SystemRoot: 'C:\\Windows',
    SystemDrive: 'C:',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    PATHEXT: '.COM;.EXE',
  })
  assert.equal(env.TEMP, root)
  assert.equal(env.TMP, root)
  assert.equal(env.SystemDrive, 'C:')
  assert.equal(env.ComSpec, 'C:\\Windows\\System32\\cmd.exe')
})
