import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { context } from '../src/storage.js'
import { configure } from '../src/backups.js'

export async function roundTrip(t, tool, originals, choice, inspect, env = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-adapter-'))
  t.after(() => fs.rmSync(home, { force: true, recursive: true }))
  const ctx = context(undefined, home, env)
  const paths = tool.paths(ctx)
  for (const [index, original] of originals.entries()) {
    if (original !== null) {
      fs.mkdirSync(path.dirname(paths[index]), { recursive: true })
      fs.writeFileSync(paths[index], original)
    }
  }
  const specs = tool.files(ctx, { key: 'sk-demo-test', models: [choice.model], ...choice })
  for (let pass = 0; pass < 2; pass++) {
    assert.equal((await configure(ctx, tool.bin, specs)).applied, true)
    await inspect(
      paths.map((f) => fs.readFileSync(f, 'utf8')),
      paths,
    )
  }
  assert.equal((await configure(ctx, tool.bin, [], { mode: 'restore' })).applied, true)
  for (const [i, original] of originals.entries()) {
    if (original === null) assert.equal(fs.existsSync(paths[i]), false)
    else assert.equal(fs.readFileSync(paths[i], 'utf8'), original)
  }
}
