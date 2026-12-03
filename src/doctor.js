import path from 'node:path'
import fs from 'node:fs'
import { tools } from './catalog.js'
import { ledger } from './backups.js'
import { checkPath, readText } from './storage.js'
import { document, field } from './formats.js'
import { isDeepStrictEqual } from 'node:util'
const overrides = {
  'claude-desktop': [],
  claude: [
    'CLAUDE_CONFIG_DIR',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_MODEL',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
  ],
  codex: ['CODEX_HOME', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_PROFILE'],
  gemini: [
    'GEMINI_CLI_HOME',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GEMINI_MODEL',
    'GOOGLE_GEMINI_BASE_URL',
    'GOOGLE_GENAI_USE_VERTEXAI',
    'GOOGLE_GENAI_USE_GCA',
  ],
  opencode: [
    'XDG_CONFIG_HOME',
    'OPENCODE_CONFIG',
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_CONFIG_CONTENT',
  ],
}
export function diagnose(ctx, cwd = ctx.preview ? ctx.home : process.cwd()) {
  const report = [
    'BuNaNa CLI · 配置诊断',
    '运行环境 ' +
      (process.env.WSL_DISTRO_NAME ? 'WSL' : process.platform) +
      ' / Node ' +
      process.versions.node,
  ]
  for (const [id, tool] of Object.entries(tools)) {
    const notes = [],
      paths = tool.paths(ctx),
      book = ledger(ctx, id)
    const managed = Object.keys(book.active)
    for (const file of [...paths, ...managed]) checkPath(ctx, file)
    if (!managed.length) notes.push('尚未接入')
    if (managed.some((f) => !paths.includes(f)))
      notes.push('当前配置目录与上次接入的目录不同，先恢复原目录或清理路径变量')
    for (const name of overrides[id])
      if (ctx.env[name]) notes.push('已设置环境变量 ' + name + '，请核对其优先级')
    for (const f of managed) {
      try {
        const owned = book.active[f],
          doc = document(owned.format, readText(f))
        if (Object.values(owned.owned).some((v) => !isDeepStrictEqual(field(doc, v.keys), v.last)))
          notes.push('受管字段有手动修改：' + path.basename(f))
      } catch {
        notes.push('无法解析或读取配置文件')
      }
    }
    const candidates = {
      'claude-desktop': [],
      claude: ['.claude/settings.local.json', '.claude/settings.json'],
      codex: ['.codex/config.toml'],
      gemini: ['.gemini/.env', '.env', '.gemini/settings.json'],
      opencode: [
        'opencode.jsonc',
        'opencode.json',
        '.opencode/opencode.jsonc',
        '.opencode/opencode.json',
      ],
    }
    for (let dir = cwd; candidates[id].length && dir !== ctx.home; dir = path.dirname(dir)) {
      if (dir === path.dirname(dir)) break
      const found = candidates[id].filter((f) => fs.existsSync(path.join(dir, f)))
      if (found.length) {
        notes.push('项目或父目录存在 ' + found.join('、') + '，启动工具时可能覆盖用户设置')
        break
      }
    }
    if (id === 'gemini' && managed.length)
      notes.push('若工作区尚未在 Gemini CLI 中确认信任，用户 .gemini/.env 可能不会加载')
    if (
      id === 'opencode' &&
      fs.existsSync(path.join(path.dirname(paths[0]), 'opencode.json')) &&
      fs.existsSync(path.join(path.dirname(paths[0]), 'opencode.jsonc'))
    )
      notes.push('同目录同时存在 .json 与 .jsonc，请检查最终加载的版本')
    if (id === 'codex') {
      try {
        if (
          JSON.parse(
            readText(checkPath(ctx, path.join(path.dirname(paths[0]), 'auth.json'))) || '{}',
          ).auth_mode === 'chatgpt'
        )
          notes.push('检测到 ChatGPT 登录，请在 Codex 中核对当前 provider')
      } catch {}
    }
    report.push(
      '\n' + tool.name,
      ...(notes.length ? notes : ['已接入，未发现上述冲突']).map((n) => '  ' + n),
    )
  }
  return { report: report.join('\n') }
}
