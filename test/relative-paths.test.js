import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { context } from '../src/storage.js'
import { tools } from '../src/catalog.js'
import { configure } from '../src/backups.js'

test('相对配置目录从项目 A 接入后，在项目 B 恢复仍只操作 A 的文件', async (t) => {
  const initial = process.cwd()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-directories-'))
  t.after(() => {
    process.chdir(initial)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const a = path.join(dir, 'a'),
    b = path.join(dir, 'b')
  fs.mkdirSync(a)
  fs.mkdirSync(b)
  const ctx = context(undefined, dir, {
    CODEX_HOME: '.profile',
    CLAUDE_CONFIG_DIR: '.claude-user',
    GEMINI_CLI_HOME: '.gemini-user',
    XDG_CONFIG_HOME: '.xdg',
  })
  for (const [id, tool] of Object.entries(tools)) {
    process.chdir(a)
    const model = { id: 'local-model', protocol: tool.protocols[0] }
    const specs = tool.files(ctx, { key: 'sample', model, models: [model], version: '1.0.0' })
    for (const spec of specs) assert.equal(path.isAbsolute(spec.path), true)
    await configure(ctx, id, specs)
    process.chdir(b)
    const otherFiles = tool.paths(ctx)
    for (const f of otherFiles) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, 'unrelated')
    }
    assert.equal((await configure(ctx, id, [], { mode: 'restore' })).applied, true)
    for (const { path: f } of specs) assert.equal(fs.existsSync(f), false)
    for (const f of otherFiles) assert.equal(fs.readFileSync(f, 'utf8'), 'unrelated')
  }
})
