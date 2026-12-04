import fs from 'node:fs'
import path from 'node:path'
import { setting } from '../backups.js'
import { document } from '../formats.js'
import { readText } from '../storage.js'

export const runtimes = {
  anthropic: ['bunana-claude', '@ai-sdk/anthropic', 'anthropic', '/v1'],
  gemini: ['bunana-gemini', '@ai-sdk/google', 'google', '/v1beta'],
  'openai-response': ['bunana-responses', '@ai-sdk/openai', 'openai/responses', '/v1'],
  openai: ['bunana-chat', '@ai-sdk/openai-compatible', 'openai-compatible', '/v1'],
}
export const opencode = {
  name: 'OpenCode',
  bin: 'opencode',
  protocols: Object.keys(runtimes),
  paths(ctx, paths = path) {
    if (ctx.env.OPENCODE_CONFIG) return [paths.resolve(ctx.env.OPENCODE_CONFIG)]
    const dir = ctx.env.OPENCODE_CONFIG_DIR
      ? paths.resolve(ctx.env.OPENCODE_CONFIG_DIR)
      : paths.resolve(ctx.env.XDG_CONFIG_HOME || paths.join(ctx.home, '.config'), 'opencode')
    const jsonc = paths.join(dir, 'opencode.jsonc'),
      json = paths.join(dir, 'opencode.json')
    return [fs.existsSync(jsonc) || !fs.existsSync(json) ? jsonc : json]
  },
  files(ctx, { key, model, models, version }) {
    const file = this.paths(ctx)[0],
      existing = document('json', readText(file))
    const parsedMajor = version ? version.match(/^v?(\d+)\./)?.[1] : undefined
    const major =
      parsedMajor !== undefined
        ? Number(parsedMajor) === 0
          ? 1
          : Number(parsedMajor)
        : existing.providers
          ? 2
          : 1
    if (major !== 1 && major !== 2)
      throw Error('无法识别 OpenCode 版本，请先安装受支持的 V1 或 V2 后再接入')
    if (major === 1 && existing.providers)
      throw Error('当前文件包含 OpenCode V2 配置，请核对安装版本')
    if (major === 2 && existing.provider)
      throw Error('当前文件包含 OpenCode V1 配置，请核对安装版本')
    const fields = [setting('model', runtimes[model.protocol][0] + '/' + model.id)]
    const section = major === 1 ? 'provider' : 'providers'
    for (const protocol of new Set(models.map((m) => m.protocol))) {
      const [id, v1, v2, suffix] = runtimes[protocol]
      const root = [section, id],
        options = major === 1 ? 'options' : 'settings'
      fields.push(
        setting([...root, 'name'], 'BuNaNa ' + protocol),
        setting(
          [...root, major === 1 ? 'npm' : 'package'],
          major === 1 ? v1 : '@opencode/ai/providers/' + v2,
        ),
        setting([...root, options, 'apiKey'], key),
        setting([...root, options, 'baseURL'], ctx.gateway + suffix),
      )
      for (const m of models.filter((m) => m.protocol === protocol))
        fields.push(setting([...root, 'models', m.id, 'name'], m.id))
    }
    return [{ path: file, format: 'json', private: true, fields }]
  },
}
