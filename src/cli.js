#!/usr/bin/env node
import { context } from './storage.js'
import { account, bootstrap, logout, pair, refresh } from './session.js'
const args = process.argv.slice(2)
const flag = name => args.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3)
try {
  const ctx = context(flag('local-preview'))
  if (flag('code')) await pair(ctx, flag('code'))
  const cmd = args.find(a => !a.startsWith('-')) || 'status'
  if (cmd === 'logout') { await logout(ctx); console.log('已退出') }
  else {
    if (cmd === 'refresh') await refresh(ctx)
    const stat = account(ctx, await bootstrap(ctx))
    console.log(stat.username, '余额', stat.balance, 'Key', stat.key?.name, stat.key?.mask)
  }
} catch (e) { console.error(e.message); process.exitCode = 1 }
