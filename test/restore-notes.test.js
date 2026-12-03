import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { context } from '../src/storage.js'
import { configure, setting } from '../src/backups.js'
import { document } from '../src/formats.js'

test('恢复受管字段时保留用户后来写的 JSONC、TOML 和 .env 注释', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-comments-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const ctx = context(undefined, dir, {})
  for (const [format, raw, annotate, notes] of [
    [
      'json',
      '{\n  "plugin": "old"\n}\n',
      (s) =>
        s
          .replace('"model"', '// 模型备注\n  "model"')
          .replace('"plugin": "old"', '"plugin": "new" /* 插件备注 */'),
      ['// 模型备注', '/* 插件备注 */'],
    ],
    [
      'toml',
      'plugin="old#literal"\r\n',
      (s) =>
        s
          .replace(/^model\s*=.*$/m, (v) => '# 模型备注\r\n' + v.trimEnd() + '  # 行末备注')
          .replace('old#literal', 'new#literal'),
      ['# 模型备注', '# 行末备注'],
    ],
    [
      'env',
      'PLUGIN=old\r\n',
      (s) =>
        s.replace('model=managed', 'model=managed  # 行末备注').replace('PLUGIN=old', 'PLUGIN=new'),
      ['# 行末备注'],
    ],
  ]) {
    const file = path.join(dir, 'config.' + format)
    fs.writeFileSync(file, raw)
    await configure(ctx, format, [{ path: file, format, fields: [setting('model', 'managed')] }])
    fs.writeFileSync(file, annotate(fs.readFileSync(file, 'utf8')))
    assert.equal((await configure(ctx, format, [], { mode: 'restore' })).applied, true)
    const result = fs.readFileSync(file, 'utf8')
    for (const note of notes) assert.equal(result.split(note).length, 2, format + ' ' + note)
    assert.match(result, /new/)
    assert.equal(Object.hasOwn(document(format, result), 'model'), false)
  }
})
