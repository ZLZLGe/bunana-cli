// Exercise the four external executables in a disposable profile against the local relay.
import version from '../src/version.cjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { desktopTurn } from './codex-desktop.mjs'
function run(...args) {
  const running = promisify(execFile)(...args)
  running.child.stdin?.end()
  return running
}
const origin = process.env.PREVIEW_URL || 'http://127.0.0.1:41325'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error('Local QA only')
const dir = fs.mkdtempSync(path.resolve('.work/native-')),
  home = path.join(dir, 'home'),
  project = path.join(dir, 'project')
fs.mkdirSync(home)
fs.mkdirSync(project)
const vendor = process.env.QA_VENDOR_BIN || path.resolve('.work/vendor/node_modules/.bin')
const env = {
  PATH: vendor + path.delimiter + process.env.PATH,
  HOME: home,
  USERPROFILE: home,
  TERM: 'dumb',
  NO_COLOR: '1',
  LANG: 'en_US.UTF-8',
  DISABLE_TELEMETRY: '1',
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  NO_PROXY: 'localhost,127.0.0.1',
  HTTP_PROXY: 'http://127.0.0.1:9',
  HTTPS_PROXY: 'http://127.0.0.1:9',
}
const opts = { env, cwd: project, timeout: 35000, maxBuffer: 2 * 1024 * 1024 }
const archive = path.resolve(process.env.QA_ARCHIVE || `artifacts/bunana-${version}.tgz`)
await run('tar', ['-xzf', archive, '-C', dir])
async function cli(...args) {
  try {
    return await run(
      process.execPath,
      [path.join(dir, 'package/dist/bin/bunana.mjs'), '--local-preview=' + origin, ...args],
      opts,
    )
  } catch (err) {
    // execFile's default error includes the full command, including the single-use pairing code.
    const detail = String(err.stderr || '')
      .replace(/(?:bc_|sk-)[\w-]+|Bearer\s+\S+/gi, '[redacted]')
      .trim()
      .slice(-450)
    throw Error(
      'Packaged CLI failed (' +
        (err.code || err.signal || 'unknown') +
        ')' +
        (detail ? ': ' + detail : ''),
    )
  }
}
async function post(route, body, token) {
  const res = await fetch(origin + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: JSON.stringify(body),
  })
  const j = await res.json()
  if (!j.success) throw Error(j.code || 'Gateway error')
  return j.data
}
const login = await post('/api/user/login', {
  username: 'preview',
  password: process.env.PREVIEW_PASSWORD || 'BuNaNa-Preview-2026',
})
const issued = await post('/api/client/auth/code', {}, login.access_token)
const target = path.join(home, '.bunana-preview', new URL(origin).port)
await cli('status', '--code=' + issued.code)
const nativeEnv = {
  ...env,
  HOME: target,
  USERPROFILE: target,
  XDG_CONFIG_HOME: path.join(target, '.config'),
  XDG_DATA_HOME: path.join(target, '.local/share'),
  XDG_CACHE_HOME: path.join(target, '.cache'),
}
fs.mkdirSync(path.join(target, '.gemini'), { recursive: true })
fs.writeFileSync(
  path.join(target, '.gemini/trustedFolders.json'),
  JSON.stringify({ [project]: 'TRUST_FOLDER' }),
  { mode: 0o600 },
)
const prompt = 'Reply with the two letters OK.'
const tools = [
  [
    'claude',
    'claude-sonnet-4-5',
    '/v1/messages',
    ['-p', prompt, '--output-format', 'json', '--no-session-persistence', '--tools', ''],
  ],
  [
    'codex',
    'gpt-5-codex',
    '/v1/responses',
    ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', prompt],
  ],
  [
    'gemini',
    'gemini-2.5-flash',
    '/v1beta/models/gemini-2.5-flash:streamGenerateContent',
    ['-p', prompt, '--output-format', 'json'],
  ],
  ['opencode', 'preview-chat', '/v1/chat/completions', ['run', prompt, '--format', 'json']],
]
const counts = async () => await (await fetch('http://127.0.0.1:41327/counts')).json()
let failures = 0
try {
  if (process.env.QA_ONLY === 'codex-desktop') {
    const binary = process.env.QA_CODEX_DESKTOP_BIN
    assert.ok(
      binary && path.isAbsolute(binary) && fs.existsSync(binary),
      'Set QA_CODEX_DESKTOP_BIN to the installed desktop app-server executable',
    )
    const model = 'gpt-5-codex'
    const originalAuth = '{"fixture":"existing-official-login"}\n'
    const dir = path.join(target, '.codex')
    fs.mkdirSync(dir, { recursive: true })
    const auth = path.join(dir, 'auth.json')
    fs.writeFileSync(auth, originalAuth)
    await cli('apply', 'codex', '--model=' + model)
    try {
      const before = await counts()
      await desktopTurn(
        binary,
        { ...nativeEnv, CODEX_HOME: dir, CFFIXED_USER_HOME: target },
        project,
        model,
      )
      assert.ok((await counts())['/v1/responses'] > (before['/v1/responses'] || 0))
      console.log(
        'PASS desktop app-server read config, listed selected model and completed an actual Responses turn',
      )
    } finally {
      await cli('restore', 'codex')
      assert.equal(fs.readFileSync(auth, 'utf8'), originalAuth)
    }
  }
  for (const [id, model, route, args] of tools) {
    if (process.env.QA_ONLY && process.env.QA_ONLY !== id) continue
    await cli('apply', id, '--model=' + model)
    try {
      const before = await counts()
      const { stdout, stderr } = await run(id, args, { ...opts, env: nativeEnv })
      assert.match(stdout + stderr, /\bOK\b/)
      assert.ok(
        (await counts())[route] > (before[route] || 0),
        'no native request at expected route',
      )
      console.log('PASS native', id, model)
    } catch (e) {
      failures++
      const brief = String(e.stderr || '') + '\n' + String(e.stdout || '')
      console.log(
        'FAIL native',
        id,
        'code',
        e.code,
        'signal',
        e.signal,
        brief
          .replace(/(?:sk-|bc_)[\w-]{5,}|Bearer\s+\S+/g, '[redacted]')
          .replaceAll(dir, '<test>')
          .slice(-1200),
      )
    } finally {
      await cli('restore', id)
    }
  }
} finally {
  await cli('logout')
}
if (failures) process.exitCode = 1
