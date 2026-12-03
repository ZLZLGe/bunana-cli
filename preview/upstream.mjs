import http from 'node:http'
const counts = Object.create(null)
http
  .createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/counts') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify(counts))
    }
    if (req.method !== 'POST') {
      res.writeHead(404)
      return res.end()
    }
    if (
      ![
        req.headers.authorization,
        req.headers['x-api-key'],
        req.headers['x-goog-api-key'],
        new URL(req.url, 'http://localhost').searchParams.get('key'),
      ].some((s) => s === 'local-fixture-only' || s === 'Bearer local-fixture-only')
    ) {
      res.writeHead(401)
      return res.end('{}')
    }
    let data = ''
    for await (const c of req) data += c
    let body
    try {
      body = JSON.parse(data)
    } catch {
      res.writeHead(400)
      return res.end('{}')
    }
    const url = new URL(req.url, 'http://localhost'),
      route = url.pathname,
      now = Math.floor(Date.now() / 1000)
    let reply
    if (route === '/v1/messages')
      reply = {
        id: 'msg_local',
        type: 'message',
        model: body.model,
        role: 'assistant',
        content: [{ type: 'text', text: 'OK' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 3, output_tokens: 1 },
      }
    else if (route === '/v1/responses')
      reply = {
        id: 'resp_local',
        object: 'response',
        created_at: now,
        status: 'completed',
        model: body.model,
        output: [
          {
            id: 'msg_local',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'OK', annotations: [] }],
          },
        ],
        usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      }
    else if (/^\/v1(?:beta)?\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/.test(route))
      reply = {
        candidates: [
          { content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP', index: 0 },
        ],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 },
      }
    else if (route === '/v1/chat/completions')
      reply = {
        id: 'chatcmpl_local',
        object: 'chat.completion',
        created: now,
        model: body.model,
        choices: [
          { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 },
      }
    else {
      res.writeHead(404)
      return res.end('{}')
    }
    counts[route] = (counts[route] || 0) + 1
    if (body.stream || url.searchParams.get('alt') === 'sse') {
      res.setHeader('Content-Type', 'text/event-stream')
      const send = (type, value) =>
        res.write((type ? 'event: ' + type + '\n' : '') + 'data: ' + JSON.stringify(value) + '\n\n')
      if (route === '/v1/messages') {
        send('message_start', {
          type: 'message_start',
          message: { ...reply, content: [], stop_reason: null },
        })
        send('content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        send('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'OK' },
        })
        send('content_block_stop', { type: 'content_block_stop', index: 0 })
        send('message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 1 },
        })
        send('message_stop', { type: 'message_stop' })
      } else if (route === '/v1/responses') {
        send('response.created', {
          type: 'response.created',
          response: { ...reply, status: 'in_progress', output: [] },
        })
        send('response.output_item.added', {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...reply.output[0], status: 'in_progress', content: [] },
        })
        send('response.output_text.delta', {
          type: 'response.output_text.delta',
          item_id: 'msg_local',
          output_index: 0,
          content_index: 0,
          delta: 'OK',
        })
        send('response.output_item.done', {
          type: 'response.output_item.done',
          output_index: 0,
          item: reply.output[0],
        })
        send('response.completed', { type: 'response.completed', response: reply })
      } else if (route.includes('chat/completions')) {
        send(null, {
          ...reply,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }],
        })
        send(null, {
          ...reply,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })
        res.write('data: [DONE]\n\n')
      } else send(null, reply)
      return res.end()
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(reply))
  })
  .listen(41327, '127.0.0.1', () => console.log('Local protocol fixture ready'))
