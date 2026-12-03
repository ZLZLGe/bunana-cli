import test from 'node:test'
import assert from 'node:assert/strict'
import { roundTrip } from './tool-fixture.js'
import { gemini } from '../src/tools/gemini.js'
import { document, edit } from '../src/formats.js'
test('Gemini 双文件保留 .env 注释与导出格式，路径、密钥和模型独立还原', async (t) => {
  const env = '# user\r\nexport GEMINI_API_KEY = "old"  # keep comment\r\nOTHER=ok\r\n'
  await roundTrip(
    t,
    gemini,
    ['{"mcpServers":{"mine":{}},"security":{"auth":{"selectedType":"oauth-personal"}}}', env],
    { model: { id: 'gemini-pro' } },
    ([json, raw]) => {
      assert.equal(document('json', json).security.auth.selectedType, 'gemini-api-key')
      assert.equal(document('env', raw).GOOGLE_GEMINI_BASE_URL, 'https://bananacode.online')
      assert.equal(document('env', raw).GEMINI_MODEL, 'gemini-pro')
      assert.match(raw, /export GEMINI_API_KEY = sk-demo-test  # keep comment\r\n/)
      assert.equal(document('env', raw).OTHER, 'ok')
    },
  )
  assert.throws(
    () => edit('env', 'GEMINI_API_KEY=a\nGEMINI_API_KEY=b', ['GEMINI_API_KEY'], { value: 'new' }),
    /重复/,
  )
})
