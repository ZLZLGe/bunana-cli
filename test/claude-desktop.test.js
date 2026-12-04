import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claudeDesktop, desktopProfileId } from '../src/tools/claude-desktop.js'
import { modelsFor } from '../src/catalog.js'
import { configure } from '../src/backups.js'
import { context } from '../src/storage.js'
import { workspace } from '../src/workspace.js'

test('Claude 桌面版只接受当前 Key 允许的原生角色模型', () => {
  const names = [
    'claude-sonnet-4-5',
    'anthropic/claude-haiku-4-5',
    'claude-opus-4-6',
    'claude-3-5-sonnet',
    'claude-sonnet-',
    'claude-sonnet-4-5[1m]',
    'gpt-5',
  ]
  const user = { group: 'base' }
  const catalog = {
    usable_group: { base: 1 },
    models: names.map((model_name) => ({
      model_name,
      enable_groups: ['base'],
      supported_endpoint_types: ['anthropic'],
    })),
  }
  const token = {
    status: 1,
    expired_time: -1,
    unlimited_quota: true,
    model_limits_enabled: true,
    model_limits: names.filter((n) => n !== 'claude-opus-4-6'),
  }
  assert.deepEqual(
    modelsFor('claude-desktop', { user, catalog }, token).map((m) => m.id),
    names.slice(0, 2).sort(),
  )
})

test('独立配置桌面版，恢复时保留新添加和重新排序的其他档案、官方设置与 CLI', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-desktop-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = context(undefined, home, {})
  const [profile, index, third, normal] = claudeDesktop.paths(ctx)
  const local = path.join(home, '.claude', 'settings.json')
  for (const file of [profile, normal, local]) fs.mkdirSync(path.dirname(file), { recursive: true })
  const original = '{\n  "deploymentMode": "1p", "mcpServers": {"mine":{}}\n}\n'
  fs.writeFileSync(normal, original)
  fs.writeFileSync(local, 'my CLI settings')
  const previous = { id: 'my-original', name: 'Local', extra: true }
  fs.writeFileSync(
    index,
    JSON.stringify({ entries: [previous], appliedId: previous.id, flags: ['custom'] }),
  )
  const specs = claudeDesktop.files(ctx, {
    key: 'test-credential',
    model: { id: 'claude-sonnet-4-5' },
  })
  const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'))
  for (let i = 0; i < 2; i++) {
    assert.ok((await configure(ctx, 'claude-desktop', specs)).applied)
    assert.deepEqual(read(profile), {
      inferenceProvider: 'gateway',
      inferenceGatewayBaseUrl: ctx.gateway,
      inferenceGatewayApiKey: 'test-credential',
      inferenceGatewayAuthScheme: 'bearer',
      inferenceModels: ['claude-sonnet-4-5'],
    })
    assert.equal(read(index).entries.length, 2)
    assert.equal(read(index).appliedId, desktopProfileId)
    for (const file of [third, normal]) assert.equal(read(file).deploymentMode, '3p')
    if (process.platform !== 'win32') assert.equal(fs.statSync(profile).mode & 0o777, 0o600)
  }
  const meta = read(index)
  meta.entries = [meta.entries[1], { id: 'new', name: 'Next' }, previous]
  meta.appliedId = 'new'
  fs.writeFileSync(index, JSON.stringify(meta))
  const ws = workspace(ctx)
  const conflict = await ws.restore('claude-desktop')
  assert.deepEqual(
    conflict.conflicts.map((f) => f.field),
    ['appliedId'],
  )
  assert.ok(fs.existsSync(profile))
  assert.ok((await ws.restore('claude-desktop', { [conflict.conflicts[0].id]: 'keep' })).applied)
  assert.deepEqual(read(index), {
    entries: [meta.entries[1], previous],
    appliedId: 'new',
    flags: ['custom'],
  })
  assert.equal(fs.existsSync(profile), false)
  for (const f of [third, normal]) assert.equal(read(f).deploymentMode, '3p')
  assert.deepEqual(read(normal).mcpServers, { mine: {} })
  assert.equal(fs.readFileSync(local, 'utf8'), 'my CLI settings')

  // Selecting the old value explicitly restores official mode and preserves the new registered entry.
  fs.writeFileSync(normal, original)
  fs.rmSync(third)
  await configure(ctx, 'claude-desktop', specs)
  const updated = read(index)
  updated.appliedId = previous.id
  fs.writeFileSync(index, JSON.stringify(updated))
  assert.equal((await ws.restore('claude-desktop')).conflicts.length, 1)
  assert.ok((await ws.restore('claude-desktop', { all: 'replace' })).applied)
  assert.equal(read(index).appliedId, 'new')
  assert.equal(fs.readFileSync(normal, 'utf8'), original)
  assert.equal(fs.existsSync(third), false)
})

test('改选原来登记的第三方档案，只有恢复会停用它时才询问', async (t) => {
  for (const [oldMode, choice] of [
    ['1p', 'keep'],
    ['1p', 'replace'],
    ['3p', null],
  ]) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-desktop-mode-'))
    t.after(() => fs.rmSync(home, { recursive: true, force: true }))
    const ctx = context(undefined, home, {}),
      ws = workspace(ctx)
    const [profile, index, third, normal] = claudeDesktop.paths(ctx)
    for (const file of [index, normal]) fs.mkdirSync(path.dirname(file), { recursive: true })
    const original = JSON.stringify({ deploymentMode: oldMode, other: 17 })
    fs.writeFileSync(normal, original)
    if (oldMode === '3p') fs.writeFileSync(third, original)
    const meta = { entries: [{ id: 'previous', name: 'My other provider' }], appliedId: 'previous' }
    fs.writeFileSync(index, JSON.stringify(meta))
    const specs = claudeDesktop.files(ctx, { key: 'demo', model: { id: 'claude-sonnet-4-5' } })
    await configure(ctx, 'claude-desktop', specs)
    const current = JSON.parse(fs.readFileSync(index, 'utf8'))
    current.appliedId = 'previous'
    fs.writeFileSync(index, JSON.stringify(current))
    const first = await ws.restore('claude-desktop')
    if (choice) {
      assert.deepEqual(
        first.conflicts.map((c) => c.field),
        ['appliedId'],
      )
      assert.equal(JSON.parse(fs.readFileSync(normal, 'utf8')).deploymentMode, '3p')
      assert.ok((await ws.restore('claude-desktop', { [first.conflicts[0].id]: choice })).applied)
    } else assert.deepEqual(first, { applied: true, conflicts: [] })
    assert.deepEqual(JSON.parse(fs.readFileSync(index, 'utf8')), meta)
    assert.equal(fs.existsSync(profile), false)
    const mode = choice === 'replace' ? '1p' : '3p'
    assert.deepEqual(JSON.parse(fs.readFileSync(normal, 'utf8')), {
      deploymentMode: mode,
      other: 17,
    })
    assert.equal(fs.existsSync(third), mode === '3p')
  }
})

test('新安装及格式错误的 Claude 档案均可安全处理', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-desktop-new-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = context(undefined, home, {})
  const paths = claudeDesktop.paths(ctx)
  const specs = claudeDesktop.files(ctx, { key: 'local-key', model: { id: 'claude-opus-4-6' } })
  assert.ok((await configure(ctx, 'claude-desktop', specs)).applied)
  assert.ok((await configure(ctx, 'claude-desktop', [], { mode: 'restore' })).applied)
  assert.ok(paths.every((file) => !fs.existsSync(file)))
  for (const entries of [{}, [{ id: 'same' }, { id: 'same' }]]) {
    const raw = JSON.stringify({ entries })
    fs.writeFileSync(paths[1], raw)
    await assert.rejects(configure(ctx, 'claude-desktop', specs), /配置|档案/)
    assert.equal(fs.readFileSync(paths[1], 'utf8'), raw)
    assert.equal(fs.existsSync(paths[0]), false)
  }
  const win = claudeDesktop.paths(
    { home: 'C:\\Users\\Lee', env: { LOCALAPPDATA: 'D:\\Local' } },
    path.win32,
    'win32',
  )
  assert.equal(
    win[0],
    path.win32.join('D:\\Local', 'Claude-3p', 'configLibrary', desktopProfileId + '.json'),
  )
  assert.equal(win[3], 'D:\\Local\\Claude\\claude_desktop_config.json')
  assert.equal(
    claudeDesktop.paths({ home, env: { XDG_CONFIG_HOME: home } }, path.posix, 'linux')[3],
    path.join(home, 'Claude', 'claude_desktop_config.json'),
  )
  // Only the credential profile file is marked private; desktop config files stay non-private.
  assert.deepEqual(
    specs.map((s) => Boolean(s.private)),
    [true, false, false, false],
  )
})

test('Windows Claude 桌面版优先探测 MSIX 虚拟目录，其次 %APPDATA%，最后回退 %LOCALAPPDATA%', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-win-claude-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const local = path.join(root, 'AppData', 'Local')
  const roaming = path.join(root, 'AppData', 'Roaming')

  // 1. Standalone %APPDATA%\Claude (when both APPDATA and LOCALAPPDATA are set)
  const standalone = claudeDesktop.paths(
    { home: root, env: { APPDATA: roaming, LOCALAPPDATA: local } },
    path.posix,
    'win32',
  )
  assert.equal(standalone[3], path.join(roaming, 'Claude', 'claude_desktop_config.json'))
  assert.equal(standalone[2], path.join(roaming, 'Claude-3p', 'claude_desktop_config.json'))

  // 2. Existing %LOCALAPPDATA%\Claude without Roaming falls back to LOCALAPPDATA
  fs.mkdirSync(path.join(local, 'Claude'), { recursive: true })
  const localOnly = claudeDesktop.paths(
    { home: root, env: { APPDATA: roaming, LOCALAPPDATA: local } },
    path.posix,
    'win32',
  )
  assert.equal(localOnly[3], path.join(local, 'Claude', 'claude_desktop_config.json'))

  // 3. Existing %APPDATA%\Claude takes precedence over LOCALAPPDATA
  fs.mkdirSync(path.join(roaming, 'Claude'), { recursive: true })
  const roamingWins = claudeDesktop.paths(
    { home: root, env: { APPDATA: roaming, LOCALAPPDATA: local } },
    path.posix,
    'win32',
  )
  assert.equal(roamingWins[3], path.join(roaming, 'Claude', 'claude_desktop_config.json'))

  // 4. MSIX Packages\Claude_*\LocalCache\Roaming takes top priority when present
  const msixRoaming = path.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming')
  fs.mkdirSync(path.join(msixRoaming, 'Claude'), { recursive: true })
  const msix = claudeDesktop.paths(
    { home: root, env: { APPDATA: roaming, LOCALAPPDATA: local } },
    path.posix,
    'win32',
  )
  assert.equal(msix[3], path.join(msixRoaming, 'Claude', 'claude_desktop_config.json'))
  assert.equal(msix[2], path.join(msixRoaming, 'Claude-3p', 'claude_desktop_config.json'))
})
