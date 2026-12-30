import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startHeartbeat } from '../src/heartbeat.js'

test('the heartbeat pings at start and keeps going after a ping fails', async () => {
  const calls = []
  const logs = []
  const send = async (url, init) => {
    calls.push({ url, init })
    if (calls.length === 1) throw new Error('getaddrinfo ENOTFOUND')
    return { ok: true, status: 200 }
  }
  const stop = startHeartbeat({ url: 'https://status.uptime.test/ping', intervalMs: 10, log: (line) => logs.push(line), send })
  await new Promise((resolve) => setTimeout(resolve, 35))
  stop()
  assert.ok(calls.length >= 2)
  assert.equal(calls[0].url, 'https://status.uptime.test/ping')
  assert.equal(calls[0].init.method, 'POST')
  assert.match(logs[0], /heartbeat failed/)
})

test('no ping URL, no heartbeat', () => {
  let sent = false
  startHeartbeat({ url: '', send: async () => { sent = true } })()
  assert.equal(sent, false)
})
