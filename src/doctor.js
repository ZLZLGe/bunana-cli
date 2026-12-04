import path from 'node:path'
import fs from 'node:fs'
import { tools } from './catalog.js'
import { ledger } from './backups.js'
import { checkPath, isWSL, pathKey, readText } from './storage.js'
import { document, field } from './formats.js'
import { desktopProfileId } from './tools/claude-desktop.js'
import { isDeepStrictEqual } from 'node:util'
const overrides = {
  'claude-desktop': [],
  claude: [
    'CLAUDE_CONFIG_DIR',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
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
  const wsl = isWSL(ctx)
  const report = [
    'BuNaNa CLI · 配置诊断',
    '运行环境 ' + (wsl ? 'WSL' : process.platform) + ' / Node ' + process.versions.node,
  ]
  for (const [id, tool] of Object.entries(tools)) {
    const notes = [],
      paths = tool.paths(ctx)
    let book = { active: {}, baseline: {}, history: [] }
    try {
      book = ledger(ctx, id)
    } catch {
      notes.push('本地备份账本格式损坏，请检查 ~/.bunana/backups/' + id + '.json')
    }
    const managed = Object.keys(book.active)
    for (const file of [...paths, ...managed]) checkPath(ctx, file)
    if (!managed.length) notes.push('尚未接入')
    if (wsl && tool.wslHint) notes.push(tool.wslHint)
    const pathKeys = new Set(paths.map((p) => pathKey(p)))
    if (managed.some((f) => !pathKeys.has(pathKey(f))))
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
    for (
      let dir = cwd;
      candidates[id].length && pathKey(dir) !== pathKey(ctx.home);
      dir = path.dirname(dir)
    ) {
      if (pathKey(dir) === pathKey(path.dirname(dir))) break
      const found = candidates[id].filter((f) => fs.existsSync(path.join(dir, f)))
      if (found.length) {
        notes.push('项目或父目录存在 ' + found.join('、') + '，启动工具时可能覆盖用户设置')
        break
      }
    }
    if (id === 'claude-desktop' && managed.length) {
      try {
        const meta = document('desktop-profile-index', readText(checkPath(ctx, paths[1])))
        if (meta.appliedId !== desktopProfileId)
          notes.push('Claude 桌面版当前启用的第三方档案不是 BuNaNa，请在应用内切换或重新同步')
      } catch {}
      try {
        const drifted = paths
          .slice(2)
          .some((file) => document('json', readText(checkPath(ctx, file))).deploymentMode !== '3p')
        if (drifted)
          notes.push('Claude 桌面版 deploymentMode 不是 3p，当前可能仍使用官方直连模式')
      } catch {}
    }
    if (id === 'gemini') {
      if (managed.length)
        notes.push('若工作区尚未在 Gemini CLI 中确认信任，用户 .gemini/.env 可能不会加载')
      try {
        const gemEnv = document('env', readText(checkPath(ctx, paths[1])))
        for (const key of ['GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI']) {
          const val = gemEnv[key]
          if (Object.hasOwn(gemEnv, key) && val !== '' && val !== 'false' && val !== '0')
            notes.push('.gemini/.env 中设置了 ' + key + '，可能覆盖 BuNaNa 的 Gemini API 配置')
        }
      } catch {}
    }
    if (
      id === 'opencode' &&
      fs.existsSync(path.join(path.dirname(paths[0]), 'opencode.json')) &&
      fs.existsSync(path.join(path.dirname(paths[0]), 'opencode.jsonc'))
    )
      notes.push('同目录同时存在 .json 与 .jsonc，请检查最终加载的版本')
    if (id === 'codex') {
      try {
        const codexCfg = document('toml', readText(checkPath(ctx, paths[0])))
        if (typeof codexCfg.profile === 'string' && codexCfg.profile.trim())
          notes.push('config.toml 设置了顶层 profile，可能覆盖 BuNaNa 的模型和供应商配置')
      } catch {}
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
