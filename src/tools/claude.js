import path from 'node:path'
import { setting } from '../backups.js'

export const claude = {
  name: 'Claude Code',
  bin: 'claude',
  protocols: ['anthropic'],
  paths(ctx, paths = path) {
    const dir = ctx.env.CLAUDE_CONFIG_DIR
    return [
      paths.resolve(dir || paths.join(ctx.home, '.claude'), 'settings.json'),
      paths.resolve(dir || ctx.home, '.claude.json'),
    ]
  },
  files(ctx, { key, model, models }) {
    const [settings, onboarding] = this.paths(ctx)
    const env = {
      ANTHROPIC_BASE_URL: ctx.gateway,
      ANTHROPIC_AUTH_TOKEN: key,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_MODEL: model.id,
    }
    for (const slot of ['haiku', 'sonnet', 'opus']) {
      env['ANTHROPIC_DEFAULT_' + slot.toUpperCase() + '_MODEL'] =
        models.find((m) => m.id.toLowerCase().includes(slot))?.id || model.id
    }
    return [
      {
        path: settings,
        format: 'json',
        fields: [
          setting('model', model.id),
          ...Object.entries(env).map(([k, v]) => setting(['env', k], v)),
        ],
      },
      { path: onboarding, format: 'json', fields: [setting('hasCompletedOnboarding', true)] },
    ]
  },
}
