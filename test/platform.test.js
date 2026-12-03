import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { protect, context, checkPath } from '../src/storage.js'
import { tools } from '../src/catalog.js'
import { configure, setting } from '../src/backups.js'
import { document, edit } from '../src/formats.js'
test('Windows 路径、SID 权限参数、带空格和中文的用户名', () => {
  const home = 'C:\\Users\\李 明',
    w = path.win32
  const ctx = {
    home,
    env: {
      CODEX_HOME: 'D:\\Codex 自定义',
      GEMINI_CLI_HOME: 'D:\\gem',
      CLAUDE_CONFIG_DIR: 'D:\\cl',
      XDG_CONFIG_HOME: 'D:\\xdg',
    },
  }
  assert.deepEqual(tools.codex.paths(ctx, w), [
    'D:\\Codex 自定义\\config.toml',
    'D:\\Codex 自定义\\bunana-models.json',
  ])
  assert.deepEqual(tools.claude.paths(ctx, w), ['D:\\cl\\settings.json', 'D:\\cl\\.claude.json'])
  assert.equal(tools.gemini.paths(ctx, w)[1], 'D:\\gem\\.gemini\\.env')
  assert.equal(tools.opencode.paths(ctx, w)[0], 'D:\\xdg\\opencode\\opencode.jsonc')
  const calls = []
  for (const dir of [true, false])
    protect(home, dir, 'win32', (bin, args) => {
      calls.push([bin, args])
      return '"DEV\\李 明","S-1-5-21-1000"'
    })
  assert.deepEqual(calls[1][1], [home, '/inheritance:r', '/grant:r', '*S-1-5-21-1000:(OI)(CI)F'])
  assert.deepEqual(calls[3][1], [home, '/inheritance:r', '/grant:r', '*S-1-5-21-1000:F'])
})
test('试用目录内的重定向路径不会写到个人配置', async (t) => {
  if (process.platform === 'win32')
    return t.skip('Creating Windows junctions requires a Windows fixture')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-path-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = context('http://127.0.0.1:8123', home)
  fs.mkdirSync(ctx.home, { recursive: true })
  const outside = path.join(home, 'personal')
  fs.mkdirSync(outside)
  fs.symlinkSync(outside, path.join(ctx.home, '.codex'))
  assert.throws(() => checkPath(ctx, path.join(ctx.home, '.codex/config.toml')), /符号链接/)
  assert.throws(() => checkPath(ctx, path.join(home, 'personal')), /超出/)
  await assert.rejects(
    configure(ctx, 'codex', [
      {
        path: path.join(ctx.home, '.codex/config.toml'),
        format: 'toml',
        fields: [setting('model', 'demo')],
      },
    ]),
    /符号链接/,
  )
  assert.deepEqual(fs.readdirSync(outside), [])
})
test('缩减分组退还旧模型的接管字段，保留用户自定义的同级字段', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-retire-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = context(undefined, home, {}),
    file = path.join(home, 'config.json')
  fs.writeFileSync(file, '{"models":{"old":{"custom":42}}}')
  const use = (names) =>
    configure(ctx, 'opencode', [
      { path: file, format: 'json', fields: names.map((n) => setting(['models', n, 'name'], n)) },
    ])
  await use(['old', 'new'])
  await use(['new'])
  assert.deepEqual(document('json', fs.readFileSync(file, 'utf8')).models, {
    old: { custom: 42 },
    new: { name: 'new' },
  })
  const env = edit('env', '\uFEFF# keep\r\nexport K=1\r\n', ['K'], { value: '2' })
  assert.equal(env, '\uFEFF# keep\r\nexport K=2\r\n')
})
