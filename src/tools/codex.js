import path from 'node:path'
import { setting } from '../backups.js'

export const codex = {
  name: 'Codex',
  bin: 'codex',
  protocols: ['openai-response'],
  paths(ctx, paths = path) {
    return [paths.resolve(ctx.env.CODEX_HOME || paths.join(ctx.home, '.codex'), 'config.toml')]
  },
  files(ctx, { key, model }) {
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
      ...Object.entries(provider).map(([k, v]) => setting(['model_providers', 'bananacode', k], v)),
    ]
    return [{ path: this.paths(ctx)[0], format: 'toml', fields }]
  },
}
