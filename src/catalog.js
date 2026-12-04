import { claude } from './tools/claude.js'
import { claudeDesktop } from './tools/claude-desktop.js'
import { codex } from './tools/codex.js'
import { gemini } from './tools/gemini.js'
import { opencode } from './tools/opencode.js'
export const tools = { claude, codex, gemini, opencode, 'claude-desktop': claudeDesktop }
export const toolFor = (id) => {
  if (!Object.hasOwn(tools, id)) throw Error('请选择支持的工具')
  return tools[id]
}
export function usable(token, now = Date.now() / 1000) {
  return Boolean(
    token &&
      token.status === 1 &&
      (token.expired_time === -1 || token.expired_time > now) &&
      (token.unlimited_quota || token.remain_quota > 0),
  )
}
const media =
  /(?:^|[-_:. /])(image|imagen|tts|whisper|audio|speech|transcribe|transcription|embedding[s]?|moderation|rerank(?:er)?|sora|veo|video|dall-e)(?:$|[-_:. /])/i
export function presetFor(id, data) {
  const key =
    { claude: 'claude_code', 'claude-desktop': 'claude_code', gemini: 'gemini_cli' }[id] || id
  return data?.catalog?.recommended_presets?.[key] || null
}

export function modelsFor(id, data, token) {
  const tool = toolFor(id),
    cat = data.catalog
  if (!usable(token)) return []
  const requested = token.group || data.user.group
  const allowed = new Set(Object.keys(cat.usable_group || {}))
  const groups =
    requested === 'auto'
      ? (token.auto_groups?.length ? token.auto_groups : cat.auto_groups || []).filter((g) =>
          allowed.has(g),
        )
      : allowed.has(requested) || (!token.group && requested === data.user.group)
        ? [requested]
        : []
  const models = []
  for (const m of cat.models || []) {
    const name = m.model_name
    if (
      !name ||
      (tool.acceptsModel && !tool.acceptsModel(name)) ||
      media.test(name) ||
      !groups.length ||
      !m.enable_groups?.some((g) => g === 'all' || groups.includes(g))
    )
      continue
    if (token.model_limits_enabled && !token.model_limits?.includes(name)) continue
    const protocols = m.supported_endpoint_types || []
    let compatible = tool.protocols.filter((p) => protocols.includes(p))
    if (id === 'opencode') {
      const preferred = /claude/i.test(name)
        ? 'anthropic'
        : /gemini/i.test(name)
          ? 'gemini'
          : /gpt|codex|^o[134]/i.test(name)
            ? 'openai-response'
            : 'openai'
      if (compatible.includes(preferred)) compatible = [preferred]
    }
    if (compatible.length) models.push({ id: name, protocol: compatible[0] })
  }
  const preset = presetFor(id, data)?.default_model
  return models.sort(
    (a, b) => Number(b.id === preset) - Number(a.id === preset) || a.id.localeCompare(b.id),
  )
}
