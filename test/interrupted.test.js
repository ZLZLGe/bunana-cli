import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { configure, pendingTool } from '../src/backups.js'
import { context } from '../src/storage.js'
import { document } from '../src/formats.js'

test('崩溃后按字段回滚，保留后来新增的插件，同字段冲突可继续解决', async (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-interrupt-'))
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }))
  const child = `
    import {configure, setting} from '${new URL('../src/backups.js', import.meta.url)}'
    import {context} from '${new URL('../src/storage.js', import.meta.url)}'
    import path from 'node:path'
    const ctx=context(undefined,process.argv[1],{})
    const specs=['first.json','second.json'].map((name)=>({path:path.join(ctx.home,name),format:'json',
      fields:[setting('model','chosen'),setting(['env','token'],'fixture-credential')]}))
    await configure(ctx,'claude',specs,{writer:async(file,state,write)=>{await write(file,state);process.exit(29)}})
  `
  for (const choice of [undefined, 'keep', 'replace']) {
    const home = fs.mkdtempSync(path.join(scratch, 'home-')),
      ctx = context(undefined, home, {})
    const first = path.join(home, 'first.json'),
      second = path.join(home, 'second.json')
    fs.writeFileSync(first, '{"original":true}\n')
    assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', child, home]).status, 29)
    assert.equal(pendingTool(ctx), 'claude')
    assert.equal(fs.existsSync(second), false)
    const user = JSON.parse(fs.readFileSync(first, 'utf8'))
    user.plugins = ['new plugin']
    if (choice) user.model = 'manual'
    fs.writeFileSync(first, JSON.stringify(user, null, 2))
    fs.writeFileSync(second, '{"model":"chosen","createdLater":true}')
    let result = await configure(ctx, 'claude', [], { mode: 'restore' })
    if (choice) {
      assert.deepEqual(
        result.conflicts.map((c) => c.field),
        ['model'],
      )
      assert.equal(pendingTool(ctx), 'claude')
      assert.match(fs.readFileSync(first, 'utf8'), /fixture-credential/)
      result = await configure(ctx, 'claude', [], {
        mode: 'restore',
        decisions: { [result.conflicts[0].id]: choice },
      })
    }
    assert.equal(result.applied, true)
    assert.equal(pendingTool(ctx), undefined)
    assert.deepEqual(document('json', fs.readFileSync(first, 'utf8')), {
      original: true,
      plugins: ['new plugin'],
      ...(choice === 'keep' ? { model: 'manual' } : {}),
    })
    assert.equal(fs.readFileSync(second, 'utf8'), '{"model":"chosen","createdLater":true}')
    assert.equal((await configure(ctx, 'claude', [], { mode: 'restore' })).applied, false)
  }
})
