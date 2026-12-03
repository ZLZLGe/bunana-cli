// Exercise the app-server distributed inside the desktop app, using its public JSON-RPC interface.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import assert from 'node:assert/strict'

export async function desktopTurn(binary, env, cwd, model) {
  const proc = spawn(binary, ['app-server', '--listen', 'stdio://'], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const lines = createInterface({ input: proc.stdout })
  const messages = lines[Symbol.asyncIterator]()
  const exited = once(proc, 'exit')
  // Keep the isolated client bounded even if it waits indefinitely for a response.
  const timer = setTimeout(() => proc.kill(), 35000)
  const send = (frame) => proc.stdin.write(JSON.stringify(frame) + '\n')
  async function next() {
    const { value, done } = await messages.next()
    if (done) throw Error('Codex Desktop app-server closed before the test completed')
    return JSON.parse(value)
  }
  let seq = 0
  async function call(method, params) {
    const id = ++seq
    send({ id, method, params })
    for (;;) {
      const msg = await next()
      if (msg.id !== id) continue
      assert.ok(!msg.error, 'Desktop RPC failed: ' + method)
      return msg.result
    }
  }
  try {
    await call('initialize', {
      clientInfo: { name: 'bunana_qa', version: '1' },
      capabilities: { experimentalApi: true },
    })
    send({ method: 'initialized', params: {} })
    const { config } = await call('config/read', {})
    assert.equal(config.model_provider, 'bananacode')
    assert.equal(config.model, model)
    const list = await call('model/list', { limit: 100 })
    assert.ok(list.data.some((entry) => entry.model === model || entry.id === model))
    const thread = await call('thread/start', {
      cwd,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      ephemeral: true,
    })
    assert.equal(thread.model, model)
    assert.equal(thread.modelProvider, 'bananacode')
    await call('turn/start', {
      threadId: thread.thread.id,
      input: [{ type: 'text', text: 'Reply OK.' }],
    })
    let reply
    for (;;) {
      const msg = await next()
      if (msg.method === 'item/completed' && msg.params.item?.type === 'agentMessage')
        reply = msg.params.item.text
      if (msg.method === 'turn/completed') {
        assert.equal(msg.params.turn.status, 'completed')
        assert.equal(reply?.trim(), 'OK')
        return
      }
    }
  } finally {
    clearTimeout(timer)
    lines.close()
    proc.kill()
    await exited
  }
}
