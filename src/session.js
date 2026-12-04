import version from './version.cjs'
import path from 'node:path'
import os from 'node:os'
import { checkPath, locked, readJSON, writeText, jsonText } from './storage.js'

export class GatewayError extends Error {
  constructor(status, code) {
    const pair = code === 'CLIENT_SETUP_CODE_INVALID'
    super(
      pair
        ? '授权码已过期或已使用。请回到密钥页重新生成，再运行新命令。'
        : status === 401
          ? '登录已失效，请回到密钥页重新配对（' + code + '）'
          : '网关请求失败（' + status + '，' + code + '）',
    )
    this.status = status
    this.code = code
  }
}
export async function request(ctx, route, { method = 'GET', body, bearer } = {}) {
  const url = new URL(route, ctx.gateway)
  if (url.origin !== ctx.gateway) throw Error('目的地址与配对网关不一致')
  const res = await fetch(url, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      'Content-Type': 'application/json',
      ...(bearer && { Authorization: 'Bearer ' + bearer }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.success !== true)
    throw new GatewayError(
      res.status,
      /^[A-Z0-9_]{1,70}$/.test(data.code) ? data.code : 'REQUEST_FAILED',
    )
  return data.data
}
const file = (ctx) => checkPath(ctx, path.join(ctx.state, 'session.json'))
export function session(ctx) {
  const stored = readJSON(file(ctx))
  if (!stored || stored.gateway !== ctx.gateway)
    throw Error('请到 ' + ctx.gateway + '/keys 点「一键配置 CLI」完成配对')
  return stored
}
export async function pair(ctx, code) {
  return locked(ctx, 'session', async () => {
    const target = file(ctx)
    let old = null
    try {
      old = readJSON(target)
    } catch (e) {
      if (!String(e?.message || '').startsWith('本地状态文件格式有误')) throw e
    }
    const result = await request(ctx, '/api/client/auth/exchange', {
      method: 'POST',
      body: { code, device_name: os.hostname(), cli_version: version },
    })
    if (!result?.access_token || !result.refresh_token) throw Error('网关没有返回完整会话')
    const next = { ...result, gateway: ctx.gateway }
    await writeText(target, jsonText(next), { private: true })
    if (old?.gateway === ctx.gateway && old.refresh_token !== next.refresh_token) {
      await request(ctx, '/api/client/auth/logout', {
        method: 'POST',
        body: { refresh_token: old.refresh_token },
      }).catch(() => {})
    }
    return next
  })
}
export async function refresh(ctx, previous) {
  return locked(ctx, 'session', async () => {
    const current = session(ctx)
    if (previous && previous !== current.access_token) return current
    const next = await request(ctx, '/api/client/auth/refresh', {
      method: 'POST',
      body: { refresh_token: current.refresh_token },
    })
    const saved = { ...current, ...next }
    await writeText(file(ctx), jsonText(saved), { private: true })
    return saved
  })
}
export async function authorized(ctx, route, options) {
  let current = session(ctx)
  if (current.access_expires_at <= Date.now() / 1000 + 10)
    current = await refresh(ctx, current.access_token)
  try {
    return await request(ctx, route, { ...options, bearer: current.access_token })
  } catch (e) {
    if (e.status !== 401) throw e
    current = await refresh(ctx, current.access_token)
    return request(ctx, route, { ...options, bearer: current.access_token })
  }
}
export const bootstrap = (ctx) => authorized(ctx, '/api/client/bootstrap')
export function account(ctx, data) {
  const id = session(ctx).api_key?.id
  const t = data.tokens?.find((t) => t.id === id)
  return {
    username: data.user.username,
    balance: data.user.quota / data.site.quota_per_unit,
    key: t
      ? {
          id,
          name: t.name,
          mask: '••••' + (session(ctx).api_key.key || '').slice(-4),
          group: t.group,
        }
      : null,
  }
}
export async function logout(ctx) {
  return locked(ctx, 'session', async () => {
    const current = session(ctx)
    try {
      await request(ctx, '/api/client/auth/logout', {
        method: 'POST',
        body: { refresh_token: current.refresh_token },
      })
    } catch (e) {
      if (!(e instanceof GatewayError && e.status === 401)) throw e
    }
    await writeText(file(ctx), null)
  })
}
