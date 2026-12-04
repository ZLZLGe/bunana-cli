import path from 'node:path'
import { setting } from '../backups.js'

function modelVersionParts(id) {
  const name = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id
  const dateMatch = name.match(/(?:^|[-_.])(20\d{6})(?:$|[-_.])/)
  const date = dateMatch ? Number(dateMatch[1]) : 0
  const base = (dateMatch ? name.replace(dateMatch[1], '') : name).split('[')[0]
  const nums = [...base.matchAll(/(?:^|[-_.])(\d{1,3})(?=$|[-_.])/g)].map((m) => Number(m[1]))
  return { nums, date }
}

function compareModelVersionDesc(aId, bId) {
  const a = modelVersionParts(aId),
    b = modelVersionParts(bId)
  const len = Math.max(a.nums.length, b.nums.length)
  for (let i = 0; i < len; i++) {
    const diff = (b.nums[i] || 0) - (a.nums[i] || 0)
    if (diff !== 0) return diff
  }
  if ((a.date === 0) !== (b.date === 0)) return a.date === 0 ? -1 : 1
  if (a.date !== b.date) return b.date - a.date
  if (aId.length !== bId.length) return aId.length - bId.length
  return bId.localeCompare(aId)
}

function pickSlotModel(slot, model, models, preset) {
  if (model.id.toLowerCase().includes(slot)) return model.id
  const candidates = models.filter((m) => m.id.toLowerCase().includes(slot))
  if (!candidates.length) return model.id
  const upper = slot.toUpperCase()
  const presetId =
    preset?.['default_' + slot + '_model'] ||
    preset?.[slot + '_model'] ||
    preset?.[slot] ||
    preset?.['ANTHROPIC_DEFAULT_' + upper + '_MODEL'] ||
    (preset?.default_model?.toLowerCase().includes(slot) ? preset.default_model : null)
  if (presetId && candidates.some((m) => m.id === presetId)) return presetId
  return [...candidates].sort((a, b) => compareModelVersionDesc(a.id, b.id))[0].id
}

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
  files(ctx, { key, model, models = [model], preset }) {
    const [settings, onboarding] = this.paths(ctx)
    const env = {
      ANTHROPIC_BASE_URL: ctx.gateway,
      ANTHROPIC_AUTH_TOKEN: key,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_MODEL: model.id,
    }
    for (const slot of ['haiku', 'sonnet', 'opus']) {
      env['ANTHROPIC_DEFAULT_' + slot.toUpperCase() + '_MODEL'] = pickSlotModel(
        slot,
        model,
        models,
        preset,
      )
    }
    return [
      {
        path: settings,
        format: 'json',
        private: true,
        fields: [
          setting('model', model.id),
          ...Object.entries(env).map(([k, v]) => setting(['env', k], v)),
        ],
      },
      { path: onboarding, format: 'json', fields: [setting('hasCompletedOnboarding', true)] },
    ]
  },
}
