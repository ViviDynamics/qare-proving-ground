import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { form, signIn, startStack } from './helpers.js'

let stack
before(async () => {
  stack = await startStack()
  await stack.cli('seed')
})
after(() => stack.close())

const get = (path, cookie) => fetch(`${stack.base}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} })
const post = (path, fields, cookie) => {
  const { body, ...headers } = form(fields)
  return fetch(`${stack.base}${path}`, { method: 'POST', redirect: 'manual', headers: { ...headers, ...(cookie ? { cookie } : {}) }, body })
}

test('health answers 200 with status ok', async () => {
  const res = await get('/up')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { status: 'ok' })
})

test('the sign-in page has labelled Email and Password fields and a Sign in button', async () => {
  const html = await (await get('/signin')).text()
  assert.match(html, /<h1>Sign in to Taskboard<\/h1>/)
  assert.match(html, /<label for="email">Email<\/label>/)
  assert.match(html, /<label for="password">Password<\/label>/)
  assert.match(html, /<button type="submit">Sign in<\/button>/)
})

test('the reset page asks for one labelled Email field and no password, linked from sign-in', async () => {
  assert.match(await (await get('/signin')).text(), /<a href="\/forgot-password">Forgot your password\?<\/a>/)
  const html = await (await get('/forgot-password')).text()
  assert.match(html, /<h1>Reset your password<\/h1>/)
  assert.match(html, /<label for="email">Email<\/label>/)
  assert.doesNotMatch(html, /type="password"/)
  assert.match(html, /<button type="submit">Send reset link<\/button>/)
})

test('sending a reset link answers the same for any address', async () => {
  for (const email of ['owner@taskboard.test', 'nobody@taskboard.test']) {
    const res = await post('/forgot-password', { email })
    assert.equal(res.status, 200)
    assert.match(await res.text(), /If that address has an account, we have sent it a reset link\./)
  }
})

test('a wrong password stays on the sign-in page with an error and sets no session', async () => {
  const res = await post('/signin', { email: 'owner@taskboard.test', password: 'not-the-password' })
  assert.equal(res.status, 401)
  assert.equal(res.headers.get('set-cookie'), null)
  const html = await res.text()
  assert.match(html, /Email or password is incorrect\./)
  assert.match(html, /<h1>Sign in to Taskboard<\/h1>/)
})

test('signing in lands on Your tasks, which lists the seeded tasks and their counts', async () => {
  const res = await post('/signin', { email: 'owner@taskboard.test', password: 'owner-password-1' })
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), '/tasks')
  const cookie = res.headers.get('set-cookie').split(';')[0]
  const html = await (await get('/tasks', cookie)).text()
  assert.match(html, /<h1>Your tasks<\/h1>/)
  assert.match(html, /3 open, 1 done/)
  assert.match(html, /Renew the team&#39;s domain/)
  assert.match(html, /Signed in as owner@taskboard.test/)
  assert.doesNotMatch(html, /Review the onboarding checklist/, 'another user\'s task is not listed')
})

test('a page that needs a user sends a visitor to sign in and back', async () => {
  const res = await get('/exports')
  assert.equal(res.status, 303)
  assert.equal(res.headers.get('location'), '/signin?next=%2Fexports')
  const back = await post('/signin', { email: 'owner@taskboard.test', password: 'owner-password-1', next: '/exports' })
  assert.equal(back.headers.get('location'), '/exports')
  const offsite = await post('/signin', { email: 'owner@taskboard.test', password: 'owner-password-1', next: '//elsewhere.test/' })
  assert.equal(offsite.headers.get('location'), '/tasks')
})

test('the Open and Done filters list only tasks with that status', async () => {
  const cookie = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  const done = await (await get('/tasks?status=done', cookie)).text()
  assert.match(done, /Book the room for the planning day/)
  assert.doesNotMatch(done, /Order new laptop chargers/)
  assert.match(done, /<a href="\/tasks\?status=done" aria-current="page">Done<\/a>/)
  const open = await (await get('/tasks?status=open', cookie)).text()
  assert.match(open, /Order new laptop chargers/)
  assert.doesNotMatch(open, /Book the room for the planning day/)
})

test('creating a task without a title shows Title is required.', async () => {
  const cookie = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  const res = await post('/tasks', { title: ' ', due_on: '', notes: 'kept' }, cookie)
  assert.equal(res.status, 422)
  const html = await res.text()
  assert.match(html, /Title is required\./)
  assert.match(html, />kept<\/textarea>/)
})

test('a new task opens on its own page, and Mark as done then Reopen change its status', async () => {
  const cookie = await signIn(stack.base, 'member@taskboard.test', 'member-password-1')
  const created = await post('/tasks', { title: 'Water the plants', due_on: '2027-03-01', notes: '' }, cookie)
  assert.equal(created.status, 303)
  const location = created.headers.get('location')
  assert.match(location, /^\/tasks\/\d+\?flash=Task%20created\.$/)
  const page = await (await get(location, cookie)).text()
  assert.match(page, /<h1>Water the plants<\/h1>/)
  assert.match(page, /Task created\./)
  assert.match(page, /<button type="submit">Mark as done<\/button>/)
  const id = /\/tasks\/(\d+)/.exec(location)[1]
  const doneAt = (await post(`/tasks/${id}/complete`, {}, cookie)).headers.get('location')
  const donePage = await (await get(doneAt, cookie)).text()
  assert.match(donePage, /Task marked as done\./)
  assert.match(donePage, /<dt>Status<\/dt><dd>Done<\/dd>/)
  assert.match(donePage, /<button type="submit">Reopen<\/button>/)
  await post(`/tasks/${id}/reopen`, {}, cookie)
  assert.match(await (await get(`/tasks/${id}`, cookie)).text(), /<dt>Status<\/dt><dd>Open<\/dd>/)
})

test('another user\'s task page is not found', async () => {
  const owner = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  const member = await signIn(stack.base, 'member@taskboard.test', 'member-password-1')
  const memberTask = stack.db.prepare("SELECT id FROM tasks WHERE title = 'Review the onboarding checklist'").get()
  assert.equal((await get(`/tasks/${memberTask.id}`, member)).status, 200)
  assert.equal((await get(`/tasks/${memberTask.id}`, owner)).status, 404)
})

test('the account page shows the API token', async () => {
  const cookie = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  assert.match(await (await get('/account', cookie)).text(), /<code>tb_qa_owner_token<\/code>/)
})

test('signing out ends the session', async () => {
  const cookie = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  const res = await post('/signout', {}, cookie)
  assert.equal(res.headers.get('location'), '/signin')
  assert.equal((await get('/tasks', cookie)).status, 303)
})
