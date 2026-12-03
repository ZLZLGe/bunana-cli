import { session, bootstrap, account, authorized } from './session.js'
import { checkPath, locked } from './storage.js'
import { configure, ledger, pendingTool } from './backups.js'
import { tools, toolFor, usable, modelsFor } from './catalog.js'
import { detect } from './detect.js'

export function workspace(
  ctx,
  { getBootstrap = bootstrap, call = authorized, getSession = session, version = detect } = {},
) {
  const versions = new Map()
  async function installed(id) {
    const cached = versions.get(id)
    if (cached && cached.expire > Date.now()) return cached.result
    const result = await version(ctx, id)
    versions.set(id, { result, expire: Date.now() + 30000 })
    return result
  }
  function bound(data) {
    const s = getSession(ctx)
    const token = data.tokens.find((t) => t.id === s.api_key?.id)
    return { token, key: s.api_key?.key, userId: data.user.id }
  }
  async function apply(id, modelId, decisions, data = undefined) {
    const tool = toolFor(id)
    data ??= await getBootstrap(ctx)
    const { token, key, userId } = bound(data)
    if (!usable(token) || !key)
      throw Error('绑定的 Key 已停用、过期或额度不足，请重新配对可用的 Key')
    const models = modelsFor(id, data, token)
    if (!models.length) throw Error('这个分组没有支持 ' + tool.name + ' 的模型，已保留现有配置')
    const model = modelId ? models.find((m) => m.id === modelId) : models[0]
    if (!model) throw Error('所选模型当前不可用，请重新选择')
    const v = await installed(id)
    tool.paths(ctx).forEach((file) => checkPath(ctx, file))
    const specs = tool.files(ctx, { key, model, models, version: v })
    const active = ledger(ctx, id, { resolveActive: true }).active
    if (Object.keys(active).some((file) => !specs.some((spec) => spec.path === file)))
      throw Error('工具配置目录已切换，请先恢复原目录再接入')
    return configure(ctx, id, specs, {
      decisions,
      metadata: { model: model.id, protocol: model.protocol, tokenId: token.id, userId },
    })
  }
  async function overview() {
    const data = await getBootstrap(ctx)
    const { token } = bound(data)
    const pending = pendingTool(ctx)
    const cards = await Promise.all(
      Object.entries(tools).map(async ([id, tool]) => {
        const book = ledger(ctx, id)
        return {
          id,
          name: tool.name,
          version: await installed(id),
          paths: tool.paths(ctx),
          managed: book.metadata || null,
          models: modelsFor(id, data, token),
          active: Object.keys(book.active).length > 0 || pending === id,
          interrupted: pending === id,
        }
      }),
    )
    const user = account(ctx, data)
    return {
      user,
      usable: usable(token),
      tools: cards,
      groups: data.catalog.group_order || Object.keys(data.catalog.usable_group || {}),
      checkin: {
        enabled: data.checkin.enabled,
        done: data.checkin.checked_in_today,
        challenge: data.checkin.turnstile_required,
        url: ctx.gateway + '/profile',
      },
      topup: ctx.gateway + '/wallet',
      gateway: ctx.gateway,
      preview: ctx.preview,
    }
  }
  async function switchGroup(group, confirmId) {
    const data = await getBootstrap(ctx),
      { token, userId } = bound(data)
    if (!usable(token) || token.id !== confirmId) throw Error('绑定的 Key 已变化，请重新确认')
    if (!Object.hasOwn(data.catalog.usable_group, group) && group !== '')
      throw Error('所选分组不可用')
    if (token.group !== group)
      await call(ctx, '/api/client/tokens/' + token.id + '/group', {
        method: 'PATCH',
        body: { group },
      })
    const after = await getBootstrap(ctx),
      now = bound(after)
    if (now.token?.id !== confirmId || now.token.group !== group)
      throw Error('分组状态已变化，请刷新后确认')
    const results = []
    for (const [id, tool] of Object.entries(tools)) {
      const { metadata } = ledger(ctx, id)
      if (metadata?.tokenId !== confirmId || metadata.userId !== userId) continue
      try {
        const choices = modelsFor(id, after, now.token)
        const model = choices.find((m) => m.id === metadata.model) || choices[0]
        const result = await apply(id, model?.id, {}, after)
        results.push({
          id,
          name: tool.name,
          message: result.applied ? '已同步' : '有手动修改，请在工具卡片处理',
          ...result,
        })
      } catch (e) {
        results.push({ id, name: tool.name, message: e.message, applied: false })
      }
    }
    return { group, results }
  }
  return {
    overview,
    apply: (...args) => locked(ctx, 'actions', () => apply(...args)),
    switchGroup: (...args) => locked(ctx, 'actions', () => switchGroup(...args)),
    restore: (id, decisions = {}, snapshot, snapshotDir) => {
      toolFor(id)
      return locked(ctx, 'actions', () =>
        configure(ctx, id, [], {
          mode: snapshot ? 'snapshot' : 'restore',
          decisions,
          snapshot,
          snapshotDir,
        }),
      )
    },
    async checkin() {
      const data = await getBootstrap(ctx)
      if (!data.checkin.enabled) throw Error('站内签到暂未开放')
      if (data.checkin.checked_in_today) return { message: '今天已经签到' }
      if (data.checkin.turnstile_required) return { url: ctx.gateway + '/profile' }
      await call(ctx, '/api/user/checkin', { method: 'POST' })
      return { message: '签到成功' }
    },
  }
}
