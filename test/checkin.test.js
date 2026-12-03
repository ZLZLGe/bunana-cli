import test from 'node:test'
import assert from 'node:assert/strict'
import { workspace } from '../src/workspace.js'
test('需要人机验证时打开站内签到，已签不重复提交', async () => {
  const checkin = { enabled: true, checked_in_today: false, turnstile_required: true }
  let posts = 0
  const ws = workspace(
    { gateway: 'https://bananacode.online' },
    {
      getBootstrap: async () => ({ checkin }),
      call: async (ctx, route, opts) => {
        assert.equal(route, '/api/user/checkin')
        assert.equal(opts.method, 'POST')
        posts++
      },
    },
  )
  assert.deepEqual(await ws.checkin(), { url: 'https://bananacode.online/profile' })
  assert.equal(posts, 0)
  checkin.turnstile_required = false
  await ws.checkin()
  assert.equal(posts, 1)
  checkin.checked_in_today = true
  assert.match((await ws.checkin()).message, /已经签到/)
  assert.equal(posts, 1)
})
