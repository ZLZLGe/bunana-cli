import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  protect,
  context,
  checkPath,
  findPathKey,
  isWSL,
  locked,
  pathKey,
  redactError,
  writeText,
} from '../src/storage.js'
import { tools } from '../src/catalog.js'
import { configure, setting } from '../src/backups.js'
import { document, edit } from '../src/formats.js'
test('Windows 路径、SID 权限参数与缓存、非 NTFS 降级、带空格和中文的用户名', () => {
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
  const exec = (bin, args, opts) => {
    calls.push([bin, args, opts])
    return '"DEV\\李 明","S-1-5-21-1000"'
  }
  protect(home, true, 'win32', exec)
  protect(home, false, 'win32', exec)
  // whoami is cached per executor; only 1 whoami + 2 icacls calls.
  assert.equal(calls.filter(([bin]) => bin === 'whoami').length, 1)
  assert.equal(calls[0][2].windowsHide, true)
  assert.deepEqual(calls[1][1], [
    home,
    '/inheritance:r',
    '/grant:r',
    '*S-1-5-21-1000:(OI)(CI)F',
    '/grant:r',
    '*S-1-5-18:(OI)(CI)F',
  ])
  assert.equal(calls[1][2].windowsHide, true)
  assert.deepEqual(calls[2][1], [
    home,
    '/inheritance:r',
    '/grant:r',
    '*S-1-5-21-1000:F',
    '/grant:r',
    '*S-1-5-18:F',
  ])
  // Non-NTFS failure on icacls degrades gracefully without throwing.
  assert.doesNotThrow(() =>
    protect(home, false, 'win32', (bin) => {
      if (bin === 'whoami') return '"DEV\\Lee","S-1-5-21-2000"'
      throw Error('icacls unsupported on FAT32')
    }),
  )
})
test('writeText private 标志控制权限，恢复文件不带 private 标记', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-priv-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const secretFile = path.join(home, 'secret.json')
  const plainFile = path.join(home, 'plain.json')
  await writeText(secretFile, '{"k":1}\n', { private: true })
  await writeText(plainFile, '{"p":1}\n')
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600)
  }
  const ctx = context(undefined, home, {})
  const observed = []
  const cfg = path.join(home, 'cfg.json')
  fs.writeFileSync(cfg, '{"a":1}\n')
  await configure(
    ctx,
    'demo',
    [{ path: cfg, format: 'json', private: true, fields: [setting('a', 2)] }],
    {
      writer: async (f, s, write) => {
        observed.push([path.basename(f), Boolean(s.private)])
        await write(f, s)
      },
    },
  )
  await configure(ctx, 'demo', [], {
    mode: 'restore',
    writer: async (f, s, write) => {
      observed.push(['restore:' + path.basename(f), Boolean(s.private)])
      await write(f, s)
    },
  })
  assert.deepEqual(observed, [
    ['cfg.json', true],
    ['demo.json', true],
    ['restore:cfg.json', false],
    ['restore:demo.json', true],
  ])
  if (process.platform !== 'win32') {
    const cred = path.join(home, 'cred.json')
    const pub = path.join(home, 'pub.json')
    fs.writeFileSync(cred, '{"secret":"before"}\n', { mode: 0o600 })
    fs.chmodSync(cred, 0o600)
    fs.writeFileSync(pub, '{"pub":"before"}\n', { mode: 0o644 })
    fs.chmodSync(pub, 0o644)
    await configure(ctx, 'priv-restore', [
      { path: cred, format: 'json', private: true, fields: [setting('secret', 'after')] },
      { path: pub, format: 'json', fields: [setting('pub', 'after')] },
    ])
    const openModes = []
    const origOpen = fs.openSync
    t.mock.method(fs, 'openSync', (p, flags, mode) => {
      if (typeof p === 'string' && path.dirname(p) === home && path.basename(p).startsWith('.bunana-'))
        openModes.push(mode)
      return origOpen.call(fs, p, flags, mode)
    })
    await configure(ctx, 'priv-restore', [], { mode: 'restore' })
    // First restored file (0o600) opens temp file at 0o600 (no 0o644 TOCTOU); second (0o644) stays 0o666.
    assert.deepEqual(openModes, [0o600, 0o666])
    assert.equal(fs.statSync(cred).mode & 0o777, 0o600)
    assert.equal(fs.statSync(pub).mode & 0o777, 0o644)
  }
})
test('isWSL 仅在 Linux 生效且不向隔离测试泄露宿主环境变量', () => {
  assert.equal(isWSL({ env: { WSL_DISTRO_NAME: 'Ubuntu' } }, 'darwin'), false)
  assert.equal(isWSL({ env: { WSL_DISTRO_NAME: 'Ubuntu' } }, 'win32'), false)
  assert.equal(isWSL({ env: { WSL_DISTRO_NAME: 'Ubuntu' } }, 'linux'), true)
  const prev = process.env.WSL_DISTRO_NAME
  process.env.WSL_DISTRO_NAME = 'HostDistro'
  try {
    assert.equal(isWSL({ preview: false, env: {} }, 'linux'), false)
    assert.equal(isWSL({ preview: true, env: {} }, 'linux'), true)
  } finally {
    if (prev === undefined) delete process.env.WSL_DISTRO_NAME
    else process.env.WSL_DISTRO_NAME = prev
  }
})
test('Windows 路径键忽略大小写与斜杠差异，locked 可回收损坏锁/过期 .reclaim 及无硬链接降级', async (t) => {
  assert.equal(
    pathKey('C:\\Users\\Lee\\.codex\\config.toml', 'win32'),
    pathKey('c:/users/lee/.codex/config.toml', 'win32'),
  )
  assert.equal(
    findPathKey({ 'C:\\Users\\Lee\\config.toml': true }, 'c:\\users\\lee\\config.toml', 'win32'),
    'C:\\Users\\Lee\\config.toml',
  )
  assert.equal(findPathKey({ '/Users/Lee/a': true }, '/users/lee/a', 'darwin'), null)

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-lock-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = context(undefined, home, {})
  fs.mkdirSync(ctx.state, { recursive: true })
  const lockFile = path.join(ctx.state, 'test.lock')
  // Corrupt lock + stale .reclaim directory.
  for (const garbage of ['not-a-pid', '0', '-12', '']) {
    fs.writeFileSync(lockFile, garbage)
    const guard = lockFile + '.reclaim'
    fs.mkdirSync(guard, { recursive: true })
    const old = new Date(Date.now() - 10000)
    fs.utimesSync(guard, old, old)
    const out = await locked(ctx, 'test', async () => 'ok-' + garbage)
    assert.equal(out, 'ok-' + garbage)
    assert.equal(fs.existsSync(lockFile), false)
  }
  // Fallback when hard links are unsupported (e.g. FAT32/SMB).
  const out = await locked(ctx, 'nolink', async () => 'fallback-ok', {
    link: () => {
      throw Object.assign(Error('unsupported'), { code: 'ENOTSUP' })
    },
  })
  assert.equal(out, 'fallback-ok')
  assert.equal(fs.existsSync(path.join(ctx.state, 'nolink.lock')), false)
})
test('redactError 隐藏 sk-/bc_/Bearer 与 JWT，.env 正确反转义反斜杠并拒绝孤立引号', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123'
  const msg = redactError(
    Error('failed sk-secret1234 bc_token9876 Bearer topsecret ' + jwt + ' end'),
  )
  assert.equal(msg.includes('sk-secret'), false)
  assert.equal(msg.includes('bc_token'), false)
  assert.equal(msg.includes('topsecret'), false)
  assert.equal(msg.includes('eyJhbGci'), false)
  assert.match(msg, /\[已隐藏\]/)

  const round = edit('env', '', ['WIN_PATH'], { value: 'C:\\Users\\new\\nline' })
  assert.equal(document('env', round).WIN_PATH, 'C:\\Users\\new\\nline')
  assert.deepEqual({ ...document('env', 'BAD="\n') }, { BAD: { duplicate: true } })
  assert.deepEqual({ ...document('env', "BAD='\n") }, { BAD: { duplicate: true } })
  assert.deepEqual({ ...document('env', 'EMPTY=""\n') }, { EMPTY: '' })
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
