import { ledger } from './backups.js'
import { document } from './formats.js'
import { checkPath, findPathKey, pathKey, readText } from './storage.js'
import { toolFor, modelsFor } from './catalog.js'
import { session, bootstrap } from './session.js'
import { runtimes } from './tools/opencode.js'
import { desktopProfileId } from './tools/claude-desktop.js'

export async function testTool(ctx, id) {
  const tool = toolFor(id),
    book = ledger(ctx, id)
  if (!book.metadata) throw Error('请先接入这款工具')
  const { model, protocol, tokenId, userId } = book.metadata
  const auth = session(ctx),
    boot = await bootstrap(ctx),
    token = boot.tokens.find((t) => t.id === tokenId)
  if (
    auth.api_key?.id !== tokenId ||
    userId !== boot.user.id ||
    !modelsFor(id, boot, token).some((m) => m.id === model && m.protocol === protocol)
  )
    throw Error('当前 Key 或分组无法使用已配置模型')
  const paths = tool.paths(ctx)
  // Releases through 0.1.2 managed only Codex's TOML. Those profiles remain testable until reconfigured.
  const hasCatalog = id === 'codex' && Boolean(findPathKey(book.active, paths[1]))
  const files = id === 'codex' && !hasCatalog ? paths.slice(0, 1) : paths
  const configs = files.map((file) => {
    const activeKey = findPathKey(book.active, file)
    if (!activeKey) throw Error('配置目录有变化，请重新检查')
    return document(book.active[activeKey].format, readText(checkPath(ctx, file)))
  })
  const [first, second] = configs
  let url, key, selected
  if (id === 'claude') {
    key = first.env?.ANTHROPIC_AUTH_TOKEN
    url = first.env?.ANTHROPIC_BASE_URL
    selected = first.model
  }
  if (id === 'claude-desktop') {
    if (
      first.inferenceProvider !== 'gateway' ||
      first.inferenceGatewayAuthScheme !== 'bearer' ||
      second.appliedId !== desktopProfileId ||
      !Object.hasOwn(second.entries || {}, desktopProfileId) ||
      configs.slice(2).some((d) => d.deploymentMode !== '3p')
    )
      throw Error('Claude 桌面版当前未使用 BuNaNa 配置，请核对后再测试')
    url = first.inferenceGatewayBaseUrl
    key = first.inferenceGatewayApiKey
    selected = first.inferenceModels?.[0]
  }
  if (id === 'codex') {
    if (
      hasCatalog &&
      (typeof first.model_catalog_json !== 'string' ||
        pathKey(first.model_catalog_json) !== pathKey(paths[1]) ||
        !second.models?.some((row) => row.slug === model && row.visibility === 'list'))
    )
      throw Error('Codex 的模型列表与配置不一致，请重新同步')
    const p = first.model_providers?.[first.model_provider]
    key = p?.experimental_bearer_token
    url = p?.base_url
    selected = first.model
  }
  if (id === 'gemini') {
    key = second.GEMINI_API_KEY
    url = second.GOOGLE_GEMINI_BASE_URL
    selected = first.model?.name
  }
  if (id === 'opencode') {
    const [provider] = runtimes[protocol],
      p = first.providers?.[provider]?.settings || first.provider?.[provider]?.options
    key = p?.apiKey
    url = p?.baseURL
    selected = first.model === provider + '/' + model ? model : null
  }
  const allowed =
    ctx.gateway + (id === 'opencode' ? runtimes[protocol][3] : id === 'codex' ? '/v1' : '')
  if (url !== allowed || key !== auth.api_key.key || selected !== model)
    throw Error('配置文件中的地址、模型或凭据已变化，请先运行诊断')
  const text = 'Reply with OK.',
    msg = [{ role: 'user', content: text }]
  let route,
    body,
    match,
    headers = { 'Content-Type': 'application/json' }
  if (protocol === 'anthropic') {
    route = '/v1/messages'
    if (id === 'claude' || id === 'claude-desktop') headers.Authorization = 'Bearer ' + key
    else headers['x-api-key'] = key
    headers['anthropic-version'] = '2023-06-01'
    body = { model, messages: msg, max_tokens: 256 }
    match = (r) =>
      r.type === 'message' &&
      Array.isArray(r.content) &&
      r.content.some((c) => (c.type === 'text' && c.text) || (c.type === 'thinking' && c.thinking))
  } else if (protocol === 'gemini') {
    route = '/v1beta/models/' + encodeURIComponent(model) + ':generateContent'
    headers['x-goog-api-key'] = key
    body = {
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { maxOutputTokens: 256 },
    }
    match = (r) => r.candidates?.[0]?.content?.parts?.some((p) => p.text)
  } else {
    headers.Authorization = 'Bearer ' + key
    if (protocol === 'openai-response') {
      route = '/v1/responses'
      body = { model, input: text, max_output_tokens: 256 }
      match = (r) => r.object === 'response' && r.output?.length > 0
    } else {
      route = '/v1/chat/completions'
      body = { model, messages: msg, max_tokens: 256 }
      match = (r) =>
        Boolean(r.choices?.[0]?.message?.content || r.choices?.[0]?.message?.reasoning_content)
    }
  }
  const res = await fetch(ctx.gateway + route, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data || !match(data))
    throw Error('模型测试未通过（HTTP ' + res.status + '），请检查网关渠道和模型')
  return { message: tool.name + ' 已通过网关收到模型回复', model, protocol }
}
