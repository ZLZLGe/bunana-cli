import path from 'node:path'
import { setting } from '../backups.js'

export const codex = {
  name: 'Codex',
  bin: 'codex',
  restartHint: '终端和桌面版需使用同一配置目录。接入或恢复后，请完全退出桌面版，重新打开并新建对话。',
  wslHint:
    '当前处于 WSL 环境，配置会写入 Linux 家目录（~/.codex），Windows 版 Codex 桌面应用不会读取该目录；如需配置 Windows 桌面版，请在 Windows 终端运行 bunana。',
  protocols: ['openai-response'],
  paths(ctx, paths = path) {
    const dir = paths.resolve(ctx.env.CODEX_HOME || paths.join(ctx.home, '.codex'))
    return [paths.join(dir, 'config.toml'), paths.join(dir, 'bunana-models.json')]
  },
  files(ctx, { key, model, models = [model], bundled = [] }) {
    const [configFile, catalogFile] = this.paths(ctx)
    const known = new Map(bundled.map((entry) => [entry.slug, entry]))
    // The native Responses catalog layout follows CC Switch v4.0.47 (MIT).
    // Publish only the bound Key's models. Unknown aliases advertise only text and standard tools.
    const rows = [...new Set([model.id, ...models.map((m) => m.id)])].map((id, priority) => {
      const entry = known.get(id) || {
        base_instructions:
          "You are Codex, a coding agent. You and the user share the same workspace and collaborate to achieve the user's goals.",
        supported_reasoning_levels: [],
        shell_type: 'shell_command',
        default_reasoning_summary: 'none',
        truncation_policy: { mode: 'bytes', limit: 10000 },
        support_verbosity: false,
        experimental_supported_tools: [],
        input_modalities: ['text'],
      }
      return {
        supports_reasoning_summaries: false,
        supports_parallel_tool_calls: false,
        ...entry,
        slug: id,
        display_name: id,
        description: id,
        visibility: 'list',
        supported_in_api: true,
        priority,
        availability_nux: null,
        upgrade: null,
        service_tiers: [],
        additional_speed_tiers: [],
      }
    })
    const provider = {
      name: 'BananaCode',
      base_url: ctx.gateway + '/v1',
      wire_api: 'responses',
      requires_openai_auth: false,
      supports_websockets: false,
      experimental_bearer_token: key,
      env_key: undefined,
      auth: undefined,
    }
    const fields = [
      setting('model_provider', 'bananacode'),
      setting('model', model.id),
      setting('model_catalog_json', catalogFile),
      ...Object.entries(provider).map(([k, v]) => setting(['model_providers', 'bananacode', k], v)),
    ]
    return [
      { path: catalogFile, format: 'json', fields: [setting('models', rows)] },
      { path: configFile, format: 'toml', private: true, fields },
    ]
  },
}
