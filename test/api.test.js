import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { startStack } from './helpers.js'

let stack
before(async () => {
  stack = await startStack()
  await stack.cli('seed')
})
after(() => stack.close())

function api(method, path, { token = 'tb_qa_owner_token', body } = {}) {
  const headers = token ? { authorization: `Bearer ${token}` } : {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  return fetch(`${stack.base}${path}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
}

test('a request without a token answers 401 with error unauthorized', async () => {
  const res = await api('GET', '/api/tasks', { token: null })
  assert.equal(res.status, 401)
  assert.match(res.headers.get('content-type'), /^application\/json/)
  assert.deepEqual(await res.json(), { error: 'unauthorized' })
  assert.equal((await api('GET', '/api/tasks', { token: 'tb_not_a_token' })).status, 401)
})

test('every API route answers 401 without a token, writes included', async () => {
  for (const [method, path] of [['GET', '/api/me'], ['POST', '/api/tasks'], ['PATCH', '/api/tasks/1'], ['DELETE', '/api/tasks/1'], ['POST', '/api/exports']]) {
    const res = await api(method, path, { token: null, body: method === 'GET' || method === 'DELETE' ? undefined : {} })
    assert.equal(res.status, 401, `${method} ${path}`)
    assert.deepEqual(await res.json(), { error: 'unauthorized' })
  }
  assert.equal(stack.db.prepare('SELECT COUNT(*) AS n FROM exports').get().n, 0, 'no export was queued')
})

test('GET /api/me names the token\'s user', async () => {
  const res = await api('GET', '/api/me')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { id: 1, email: 'owner@taskboard.test', name: 'Olive Owner' })
})

test('GET /api/tasks lists only the token\'s user\'s tasks, filtered by status', async () => {
  const all = await (await api('GET', '/api/tasks')).json()
  assert.equal(all.tasks.length, 4)
  assert.ok(all.tasks.every((t) => t.title !== 'Review the onboarding checklist'))
  const done = await (await api('GET', '/api/tasks?status=done')).json()
  assert.deepEqual(done.tasks.map((t) => t.title), ['Book the room for the planning day'])
  const bad = await api('GET', '/api/tasks?status=archived')
  assert.equal(bad.status, 422)
  assert.deepEqual(await bad.json(), { error: 'status must be one of open, done' })
})

test('POST /api/tasks creates a task and answers 201 with it', async () => {
  const res = await api('POST', '/api/tasks', { token: 'tb_qa_member_token', body: { title: 'From the API', due_on: '2027-04-01' } })
  assert.equal(res.status, 201)
  const { task } = await res.json()
  assert.equal(task.title, 'From the API')
  assert.equal(task.status, 'open')
  assert.equal(task.due_on, '2027-04-01')
  assert.equal((await api('GET', `/api/tasks/${task.id}`, { token: 'tb_qa_member_token' })).status, 200)
})

test('POST /api/tasks without a title answers 422 with error title is required', async () => {
  const res = await api('POST', '/api/tasks', { body: { notes: 'no title' } })
  assert.equal(res.status, 422)
  assert.deepEqual(await res.json(), { error: 'title is required' })
  const notJson = await api('POST', '/api/tasks', { body: 'not json' })
  assert.equal(notJson.status, 400)
  assert.deepEqual(await notJson.json(), { error: 'the body is not a JSON object' })
})

test('PATCH marks a task done and DELETE removes it', async () => {
  const { task } = await (await api('POST', '/api/tasks', { body: { title: 'Short lived' } })).json()
  const patched = await api('PATCH', `/api/tasks/${task.id}`, { body: { status: 'done' } })
  assert.equal(patched.status, 200)
  assert.equal((await patched.json()).task.status, 'done')
  assert.equal((await api('DELETE', `/api/tasks/${task.id}`)).status, 204)
  const gone = await api('GET', `/api/tasks/${task.id}`)
  assert.equal(gone.status, 404)
  assert.deepEqual(await gone.json(), { error: 'not found' })
})

test('another user\'s task is not found through the API', async () => {
  const memberTask = stack.db.prepare("SELECT id FROM tasks WHERE title = 'Review the onboarding checklist'").get()
  assert.equal((await api('GET', `/api/tasks/${memberTask.id}`)).status, 404)
  assert.equal((await api('PATCH', `/api/tasks/${memberTask.id}`, { body: { status: 'done' } })).status, 404)
  assert.equal((await api('DELETE', `/api/tasks/${memberTask.id}`)).status, 404)
})

test('an unknown API path answers 404 in JSON', async () => {
  const res = await api('GET', '/api/nothing-here')
  assert.equal(res.status, 404)
  assert.deepEqual(await res.json(), { error: 'not found' })
})
