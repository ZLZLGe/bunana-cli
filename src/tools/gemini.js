import path from 'node:path'
import { setting } from '../backups.js'
export const gemini = {
  name: 'Gemini CLI',
  bin: 'gemini',
  protocols: ['gemini'],
  paths(ctx, paths = path) {
    const dir = paths.resolve(ctx.env.GEMINI_CLI_HOME || ctx.home, '.gemini')
    return [paths.join(dir, 'settings.json'), paths.join(dir, '.env')]
  },
  files(ctx, { key, model }) {
    const [config, env] = this.paths(ctx)
    return [
      {
        path: config,
        format: 'json',
        fields: [
          setting(['security', 'auth', 'selectedType'], 'gemini-api-key'),
          setting(['model', 'name'], model.id),
        ],
      },
      {
        path: env,
        format: 'env',
        private: true,
        fields: [
          setting('GOOGLE_GEMINI_BASE_URL', ctx.gateway),
          setting('GEMINI_API_KEY', key),
          setting('GEMINI_MODEL', model.id),
        ],
      },
    ]
  },
}
