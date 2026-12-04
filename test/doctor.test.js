import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { context } from '../src/storage.js'
import { diagnose } from '../src/doctor.js'
import { configure } from '../src/backups.js'
import { claudeDesktop } from '../src/tools/claude-desktop.js'
test('项目覆盖、目录选择、环境冲突诊断只输出名称，脱敏报告不暴露用户路径与凭据', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-personal-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const project = path.join(home, 'private-project')
  fs.mkdirSync(project)
  fs.writeFileSync(path.join(project, '.env'), 'GEMINI_API_KEY=private-project-secret')
  const ctx = context(undefined, home, {
    GOOGLE_API_KEY: 'private-shell-secret',
    GEMINI_CLI_HOME: home,
  })
  const { report } = diagnose(ctx, project)
  assert.match(report, /GOOGLE_API_KEY/)
  assert.match(report, /GEMINI_CLI_HOME/)
  assert.match(report, /项目或父目录存在 .env/)
  assert.ok(!report.includes(home))
  assert.ok(!report.includes('private-'))
})

test('doctor 容忍损坏账本、检测 WSL/Codex profile/Claude 桌面版漂移/Gemini .env/Claude 槽位变量', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-doc-extra-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ctx = {
    ...context(undefined, home, {
      WSL_DISTRO_NAME: 'Ubuntu',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'custom',
      CLAUDE_CODE_USE_FOUNDRY: '1',
    }),
    platform: 'linux',
  }
  // Corrupt one ledger file
  const backupsDir = path.join(ctx.state, 'backups')
  fs.mkdirSync(backupsDir, { recursive: true })
  fs.writeFileSync(path.join(backupsDir, 'opencode.json'), '{broken')
  // Codex top-level profile
  const codexFile = path.join(home, '.codex', 'config.toml')
  fs.mkdirSync(path.dirname(codexFile), { recursive: true })
  fs.writeFileSync(codexFile, 'profile = "work"\n')
  // Gemini ~/.gemini/.env with conflicting GOOGLE_API_KEY & Vertex
  const gemEnv = path.join(home, '.gemini', '.env')
  fs.mkdirSync(path.dirname(gemEnv), { recursive: true })
  fs.writeFileSync(gemEnv, 'GOOGLE_API_KEY=secret-val\nGOOGLE_GENAI_USE_VERTEXAI=true\n')
  // Claude Desktop applied, then drifted
  const specs = claudeDesktop.files(ctx, { key: 'sk-demo', model: { id: 'claude-sonnet-4-5' } })
  await configure(ctx, 'claude-desktop', specs)
  const [, index, , normal] = claudeDesktop.paths(ctx)
  fs.writeFileSync(index, JSON.stringify({ entries: [{ id: 'other', name: 'Other' }], appliedId: 'other' }))
  fs.writeFileSync(normal, JSON.stringify({ deploymentMode: '1p' }))

  const { report } = diagnose(ctx, home)
  assert.match(report, /运行环境 WSL/)
  assert.match(report, /当前处于 WSL 环境/)
  assert.match(report, /本地备份账本格式损坏/)
  assert.match(report, /顶层 profile/)
  assert.match(report, /\.gemini\/\.env 中设置了 GOOGLE_API_KEY/)
  assert.match(report, /\.gemini\/\.env 中设置了 GOOGLE_GENAI_USE_VERTEXAI/)
  assert.match(report, /ANTHROPIC_DEFAULT_OPUS_MODEL/)
  assert.match(report, /CLAUDE_CODE_USE_FOUNDRY/)
  assert.match(report, /启用的第三方档案不是 BuNaNa/)
  assert.match(report, /deploymentMode 不是 3p/)
  assert.ok(!report.includes('secret-val'))
})
