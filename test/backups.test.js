import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { context } from '../src/storage.js'
import { configure, ledger, setting } from '../src/backups.js'
import { document } from '../src/formats.js'
export function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-tool-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return context(undefined, home, {})
}
test('仅还原接管字段，保留新增 MCP、注释，冲突可以保留或覆盖', async (t) => {
  for (const choice of ['keep', 'replace']) {
    const ctx = fixture(t),
      f = path.join(ctx.home, 'config.json')
    const raw = '{\n  // existing\n  "env":{"OLD":42},\n  "model":"original"\n}\n'
    fs.writeFileSync(f, raw)
    const spec = [
      {
        path: f,
        format: 'json',
        fields: [setting(['env', 'BUNANA'], 'secret'), setting('model', 'chosen')],
      },
    ]
    await configure(ctx, 'tool', spec)
    fs.writeFileSync(
      f,
      fs
        .readFileSync(f, 'utf8')
        .replace('chosen', 'mine')
        .replace('"model"', '"mcp":{"local":true}, "model"'),
    )
    const prior = fs.readFileSync(f, 'utf8')
    const result = await configure(ctx, 'tool', [], { mode: 'restore' })
    assert.equal(result.conflicts.length, 1)
    assert.equal(fs.readFileSync(f, 'utf8'), prior)
    await configure(ctx, 'tool', [], {
      mode: 'restore',
      decisions: { [result.conflicts[0].id]: choice },
    })
    assert.deepEqual(document('json', fs.readFileSync(f, 'utf8')), {
      env: { OLD: 42 },
      model: choice === 'keep' ? 'mine' : 'original',
      mcp: { local: true },
    })
    assert.match(fs.readFileSync(f, 'utf8'), /existing/)
  }
})
test('跨文件失败全量回滚、保留首份及最近十次快照、整文件恢复', async (t) => {
  const ctx = fixture(t),
    a = path.join(ctx.home, 'a.json'),
    b = path.join(ctx.home, 'b.json')
  fs.writeFileSync(a, '{"before": true}\n')
  const initial = fs.readFileSync(a, 'utf8')
  const specs = [a, b].map((path) => ({
    path,
    format: 'json',
    fields: [setting('model', 'first')],
  }))
  await assert.rejects(
    configure(ctx, 'app', specs, {
      writer: async (f, s, write) => {
        if (f === b) throw Object.assign(Error('busy'), { code: 'EBUSY' })
        await write(f, s)
      },
    }),
    /busy/,
  )
  assert.equal(fs.readFileSync(a, 'utf8'), initial)
  assert.equal(fs.existsSync(b), false)
  for (let i = 0; i < 12; i++) {
    specs[0].fields = [setting('model', 'm' + i)]
    await configure(ctx, 'app', specs)
  }
  assert.equal(ledger(ctx, 'app').history.length, 10)
  await configure(ctx, 'app', [], { mode: 'snapshot', snapshot: 'baseline' })
  assert.equal(fs.readFileSync(a, 'utf8'), initial)
  assert.equal(fs.existsSync(b), false)
})
