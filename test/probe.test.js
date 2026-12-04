import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { context, jsonText, writeText } from '../src/storage.js'
import { configure } from '../src/backups.js'
import { tools } from '../src/catalog.js'
import { testTool } from '../src/probe.js'

test('probe 支持思考/推理模型（reasoning_content 与 256 token 上限）且 Claude Code 使用 Bearer 鉴权', async (t) => {
  const seen = []
  const apiKey = 'sk-probe-test-key'
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = raw ? JSON.parse(raw) : {}
    if (req.url === '/api/client/bootstrap') {
      return res.end(
        JSON.stringify({
          success: true,
          data: {
            user: { id: 7, username: 'tester', group: 'default', quota: 100 },
            site: { quota_per_unit: 1 },
            tokens: [
              {
                id: 3,
                name: 'main',
                status: 1,
                expired_time: -1,
                unlimited_quota: true,
                group: 'default',
              },
            ],
            catalog: {
              usable_group: { default: 'default' },
              models: [
                {
                  model_name: 'deepseek-r1',
                  enable_groups: ['default'],
                  supported_endpoint_types: ['openai'],
                },
                {
                  model_name: 'gemini-2.5-pro',
                  enable_groups: ['default'],
                  supported_endpoint_types: ['gemini'],
                },
                {
                  model_name: 'claude-opus-4-6',
                  enable_groups: ['default'],
                  supported_endpoint_types: ['anthropic'],
                },
              ],
            },
          },
        }),
      )
    }
    seen.push({ url: req.url, headers: req.headers, body })
    if (req.url === '/v1/chat/completions') {
      return res.end(
        JSON.stringify({
          choices: [{ message: { content: '', reasoning_content: 'thinking through OK' } }],
        }),
      )
    }
    if (req.url.startsWith('/v1beta/models/')) {
      return res.end(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'OK' }] } }],
        }),
      )
    }
    if (req.url === '/v1/messages') {
      return res.end(
        JSON.stringify({
          type: 'message',
          content: [{ type: 'text', text: 'OK' }],
        }),
      )
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bunana-probe-'))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const ctx = context('http://127.0.0.1:' + server.address().port, home)
  await writeText(
    path.join(ctx.state, 'session.json'),
    jsonText({
      gateway: ctx.gateway,
      access_token: 'acc',
      refresh_token: 'ref',
      access_expires_at: Date.now() / 1000 + 3600,
      api_key: { id: 3, key: apiKey },
    }),
    { private: true },
  )

  // 1. OpenCode with openai chat reasoning model
  const ocModel = { id: 'deepseek-r1', protocol: 'openai' }
  await configure(
    ctx,
    'opencode',
    tools.opencode.files(ctx, { key: apiKey, model: ocModel, models: [ocModel], version: null }),
    { metadata: { model: ocModel.id, protocol: 'openai', tokenId: 3, userId: 7 } },
  )
  assert.match((await testTool(ctx, 'opencode')).message, /收到模型回复/)

  // 2. Gemini with thinking model
  const gemModel = { id: 'gemini-2.5-pro', protocol: 'gemini' }
  await configure(ctx, 'gemini', tools.gemini.files(ctx, { key: apiKey, model: gemModel }), {
    metadata: { model: gemModel.id, protocol: 'gemini', tokenId: 3, userId: 7 },
  })
  assert.match((await testTool(ctx, 'gemini')).message, /收到模型回复/)

  // 3. Claude Code uses Authorization: Bearer
  const claudeModel = { id: 'claude-opus-4-6', protocol: 'anthropic' }
  await configure(
    ctx,
    'claude',
    tools.claude.files(ctx, { key: apiKey, model: claudeModel, models: [claudeModel] }),
    { metadata: { model: claudeModel.id, protocol: 'anthropic', tokenId: 3, userId: 7 } },
  )
  assert.match((await testTool(ctx, 'claude')).message, /收到模型回复/)

  assert.equal(seen[0].body.max_tokens, 256)
  assert.equal(seen[1].body.generationConfig.maxOutputTokens, 256)
  assert.equal(seen[2].headers.authorization, 'Bearer ' + apiKey)
  assert.equal(seen[2].headers['x-api-key'], undefined)
  assert.equal(seen[2].body.max_tokens, 256)
})
