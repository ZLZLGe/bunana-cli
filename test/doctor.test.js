import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { context } from '../src/storage.js'
import { diagnose } from '../src/doctor.js'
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
