import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
const origin = process.env.PREVIEW_URL || 'http://127.0.0.1:41325'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('Requires the loopback QA site')
const port = new URL(origin).port,
  work = path.resolve('.work'),
  dir = fs.mkdtempSync(path.join(work, 'acceptance-')),
  home = path.join(dir, 'home')
const configHome = path.join(home, '.bunana-preview', port)
const samples = {
  '.claude/settings.json':
    '{\n  // My settings\n  "permissions":{"allow":["Read"]},"enabledPlugins":{"mine":true}\n}\n',
  '.claude.json': '{"mcpServers":{"mine":{"command":"old"}},"hasCompletedOnboarding":false}\n',
  '.codex/config.toml':
    '# My comment\r\nmodel = "old"\r\n[mcp_servers.mine]\r\ncommand = "test"\r\n',
  '.codex/auth.json': '{"auth_mode":"chatgpt","sample":"old"}\n',
  '.gemini/settings.json': '{"mcpServers":{"mine":{}},"model":{"name":"old"}}\n',
  '.gemini/.env': '# existing\r\nMY_VARIABLE=first\r\n',
  '.config/opencode/opencode.jsonc':
    '{\n // User\'s plugin\n "plugin":[],"provider":{"custom":{"name":"Mine"}}\n}\n',
}
for (const [name, raw] of Object.entries(samples)) {
  const file = path.join(configHome, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, raw)
}
const shim = path.join(dir, 'bin')
fs.mkdirSync(shim)
fs.writeFileSync(path.join(shim, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  PATH:
    shim + path.delimiter + (process.env.QA_VENDOR_BIN || '') + path.delimiter + process.env.PATH,
  npm_config_cache: path.join(dir, 'npm'),
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  NO_COLOR: '1',
  SSH_TTY: '',
  SSH_CONNECTION: '',
}
const browser = await chromium.launch({
  channel: process.env.QA_BROWSER || 'chrome',
  headless: true,
})
let child
try {
  const context = await browser.newContext({
    locale: 'zh-CN',
    permissions: ['clipboard-read', 'clipboard-write'],
    viewport: { width: 1280, height: 850 },
  })
  const page = await context.newPage()
  await page.goto(origin + '/keys')
  await page.locator('input[name=username]').fill('preview')
  await page
    .locator('input[type=password]')
    .fill(process.env.PREVIEW_PASSWORD || 'BuNaNa-Preview-2026')
  await page.getByRole('button', { name: /^登录$|^Sign in$/ }).click()
  await page
    .getByRole('button', { name: /一键配置 CLI|One-click CLI Setup/i })
    .first()
    .click({ timeout: 25000 })
  await page.getByRole('button', { name: /复制命令|Copy command/i }).click()
  const command = await page.evaluate(() => navigator.clipboard.readText())
  const argv = command.split(' ')
  assert.equal(argv.length, 7)
  assert.equal(argv[0], 'npx')
  assert.equal(argv[1], '--yes')
  assert.ok(argv[2].startsWith('--package=' + origin + '/__bunana/'))
  assert.equal(argv[3], '--')
  assert.equal(argv[4], 'bunana')
  assert.equal(argv[5], '--local-preview=' + origin)
  assert.match(argv[6], /^--code=bc_[\w-]+$/)
  const response = await fetch(argv[2].slice(10))
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (process.env.QA_ARCHIVE)
    assert.equal(bytes.equals(fs.readFileSync(process.env.QA_ARCHIVE)), true)
  console.log('PASS existing website → one-time code → clipboard → local archive')
  // The command is executed as an argv array. Only automatic desktop browser launch is intercepted.
  const args = argv.slice(1)
  if (process.platform !== 'darwin') args.push('--web', '--no-open')
  child = spawn('npx', args, { env, cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
  const launch = await new Promise((resolve, reject) => {
    let stdout = '',
      stderr = ''
    const timer = setTimeout(() => reject(Error('Console did not start')), 60000)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const match = stdout.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[a-f0-9]{64}/)
      if (match) {
        clearTimeout(timer)
        resolve(match[0])
      }
    })
    child.stderr.on('data', (c) => (stderr += c))
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(
        Error('CLI exited ' + code + ' ' + stderr.replace(/bc_[\w-]+|sk-[\w-]+/g, '…').slice(-400)),
      )
    })
  })
  const ui = await context.newPage()
  await ui.goto(launch)
  await ui.getByRole('heading', { name: 'Claude Code' }).waitFor()
  await ui.reload()
  await ui.getByRole('heading', { name: 'OpenCode' }).waitFor()
  assert.doesNotMatch(ui.url(), /token=/)
  const local = new URL(launch).origin
  const state = await ui.evaluate(() => fetch('/api/state').then((r) => r.json()))
  assert.ok(state.usable)
  assert.equal(Object.hasOwn(state, 'checkin'), false)
  assert.doesNotMatch(await ui.locator('body').innerText(), /签到/)
  assert.equal(
    await ui.getByRole('link', { name: '充值', exact: true }).getAttribute('href'),
    origin + '/wallet',
  )
  assert.ok(!JSON.stringify(state).includes('sk-'))
  assert.ok(!JSON.stringify(state).includes('refresh_token'))
  const raw = await fetch(local + '/api/state')
  assert.equal(raw.status, 401)
  console.log('PASS fresh install, browser session, reload and masked key')
  const cards = (id) =>
    ui.locator('article').filter({ has: ui.getByRole('heading', { name: id, exact: true }) })
  const choices = [
    ['Claude Code', 'claude-sonnet-4-5'],
    ['Codex', 'gpt-5-codex'],
    ['Gemini CLI', 'gemini-2.5-flash'],
    ['OpenCode', 'preview-chat'],
    ['Claude 桌面版', 'claude-sonnet-4-5'],
  ]
  const initialCounts = await (await fetch('http://127.0.0.1:41327/counts')).json()
  for (const [name, model] of choices) {
    const card = cards(name)
    await card.locator('select').selectOption(model)
    await card.getByRole('button', { name: '接入', exact: true }).click()
    await card.getByText('已接入', { exact: true }).waitFor()
    await card.getByRole('button', { name: '同步配置' }).click()
    await ui.waitForFunction(
      () => document.querySelector('main').getAttribute('aria-busy') !== 'true',
    )
    await card.getByRole('button', { name: '测试', exact: true }).click()
    await ui
      .waitForFunction(
        (name) => document.querySelector('#notice').textContent.includes(name + ' 已通过'),
        name,
        { timeout: 15000 },
      )
      .catch(async () => {
        throw Error(name + ' test: ' + (await ui.locator('#notice').innerText()))
      })
    console.log('PASS configure, repeat, actual gateway test:', name)
  }
  const finalCounts = await (await fetch('http://127.0.0.1:41327/counts')).json()
  assert.ok(finalCounts['/v1/messages'] >= (initialCounts['/v1/messages'] || 0) + 2)
  for (const route of [
    '/v1/messages',
    '/v1/responses',
    '/v1beta/models/gemini-2.5-flash:generateContent',
    '/v1/chat/completions',
  ])
    assert.ok(finalCounts[route] > (initialCounts[route] || 0), 'upstream count ' + route)
  await ui.screenshot({ path: path.join(dir, 'desktop.png'), fullPage: true })
  await ui.setViewportSize({ width: 390, height: 844 })
  await ui.evaluate(() => window.scrollTo(0, 0))
  assert.doesNotMatch(await ui.locator('body').innerText(), /签到/)
  await ui.screenshot({ path: path.join(dir, 'mobile.png') })
  assert.ok(await ui.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const [wallet] = await Promise.all([
    context.waitForEvent('page'),
    ui.getByRole('link', { name: '充值', exact: true }).click(),
  ])
  await wallet.waitForURL(origin + '/wallet')
  await wallet.close()
  await ui.getByRole('button', { name: '运行诊断' }).click()
  await ui.locator('#report:visible').waitFor()
  assert.doesNotMatch(
    await ui.locator('#report').innerText(),
    /sk-|refresh_token|private-project-secret/,
  )
  const switchTo = async (group) => {
    await ui.getByRole('combobox', { name: 'Key 分组' }).selectOption(group)
    await ui.getByRole('button', { name: '切换分组', exact: true }).click()
    await ui.getByRole('dialog').getByRole('button', { name: '确认' }).click()
    await ui.waitForFunction(
      (g) =>
        document.querySelector('main').getAttribute('aria-busy') !== 'true' &&
        document.querySelector('#notice').textContent.startsWith('分组已切换') &&
        document.querySelector('select[aria-label="Key 分组"]').value === g,
      group,
    )
  }
  await switchTo('cli-empty')
  assert.match(await ui.locator('#notice').innerText(), /保留/)
  await switchTo(state.user.key.group)
  console.log('PASS mobile, diagnostics and group switch including empty catalog')
  for (const [name] of choices) {
    const card = cards(name)
    await card.getByRole('button', { name: '恢复', exact: true }).click()
    await card.getByText('未接入', { exact: true }).waitFor()
  }
  for (const [name, raw] of Object.entries(samples))
    assert.equal(fs.readFileSync(path.join(configHome, name), 'utf8'), raw, 'restore ' + name)
  await ui.getByRole('button', { name: '关闭服务' }).click()
  await ui.getByRole('dialog').getByRole('button', { name: '确认' }).click()
  await ui.getByRole('heading', { name: '控制台已关闭' }).waitFor()
  const binary = path.join(dir, 'installed')
  fs.mkdirSync(binary)
  const archive = path.join(dir, 'bunana.tgz')
  fs.writeFileSync(archive, bytes)
  execFileSync('tar', ['-xzf', archive, '-C', binary])
  const cli = (cmd) =>
    execFileSync(
      process.execPath,
      [path.join(binary, 'package/dist/bin/bunana.mjs'), '--local-preview=' + origin, ...cmd],
      { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
  assert.match(cli(['refresh']), /已刷新/)
  assert.match(cli(['status']), /preview/)
  const help = cli(['--help']).trim()
  assert.doesNotMatch(help, /checkin|签到/i)
  assert.throws(
    () => cli(['checkin']),
    (e) => e.status === 1 && e.stderr.trim() === help,
  )
  assert.throws(
    () => cli(['status', argv[6]]),
    (e) => e.stderr.includes('已使用'),
  )
  assert.match(cli(['logout']), /已退出/)
  assert.throws(
    () => cli(['status']),
    (e) => e.stderr.includes('配对'),
  )
  console.log(
    'PASS individual byte-exact restoration, duplicate redemption, refresh, logout and shutdown',
  )
  console.log('Screenshots:', dir)
} finally {
  child?.kill()
  await browser.close()
}
