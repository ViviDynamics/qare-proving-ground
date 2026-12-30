import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { drainJobs, jobCounts, requestExport, runNextJob } from '../src/jobs.js'
import { findUserByEmail } from '../src/users.js'
import { form, signIn, startStack } from './helpers.js'

let stack
before(async () => {
  stack = await startStack()
  await stack.cli('seed')
})
after(() => stack.close())

test('an export writes the user\'s tasks as CSV to storage and mails them a download link', async () => {
  const owner = findUserByEmail(stack.db, 'owner@taskboard.test')
  const exportId = requestExport(stack.db, owner.id)
  assert.deepEqual(await runNextJob(stack.db, stack.jobDeps), { id: 1, kind: 'export', outcome: 'done' })

  const stored = stack.s3.buckets.get('taskboard-exports').get(`exports/${owner.id}/${exportId}.csv`)
  const csv = stored.body.toString()
  assert.equal(csv.split('\n')[0], 'id,title,status,due_on,notes')
  assert.equal(csv.trim().split('\n').length, 5)
  assert.match(csv, /Renew the team's domain/)

  const message = stack.smtp.messages.at(-1)
  assert.equal(message.to, 'owner@taskboard.test')
  assert.equal(message.subject, 'Your task export is ready')
  assert.match(message.text, /Your export of 4 tasks is ready\./)
  assert.match(message.text, new RegExp(`${stack.base}/exports/${exportId}/download`))
})

test('the Exports page queues an export, and once the job ran its Download link serves the CSV', async () => {
  const cookie = await signIn(stack.base, 'member@taskboard.test', 'member-password-1')
  const empty = await (await fetch(`${stack.base}/exports`, { headers: { cookie } })).text()
  assert.match(empty, /No exports yet\./)
  assert.doesNotMatch(empty, /<table|http-equiv="refresh"/)
  assert.match(empty, /<button type="submit">Export my tasks<\/button>/)
  const { body, ...headers } = form({})
  const queued = await fetch(`${stack.base}/exports`, { method: 'POST', redirect: 'manual', headers: { ...headers, cookie }, body })
  const page = await (await fetch(`${stack.base}${queued.headers.get('location')}`, { headers: { cookie } })).text()
  assert.match(page, /Export queued\. We will email you when it is ready\./)
  assert.doesNotMatch(page, /No exports yet\./)
  assert.match(page, /<td>Export \d+<\/td>/)
  assert.match(page, /<td>Queued<\/td>/)

  await drainJobs(stack.db, stack.jobDeps)
  const ready = await (await fetch(`${stack.base}/exports`, { headers: { cookie } })).text()
  assert.match(ready, /<td>Ready<\/td>/)
  const link = /href="(\/exports\/\d+\/download)"/.exec(ready)[1]
  const download = await fetch(`${stack.base}${link}`, { headers: { cookie } })
  assert.equal(download.status, 200)
  assert.match(download.headers.get('content-disposition'), /attachment; filename="taskboard-export-\d+\.csv"/)
  assert.match(await download.text(), /Review the onboarding checklist/)

  const owner = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  assert.equal((await fetch(`${stack.base}${link}`, { headers: { cookie: owner } })).status, 404, 'another user cannot download it')
})

test('Email me a reminder on a task\'s page mails the task\'s owner a reminder of it', async () => {
  const cookie = await signIn(stack.base, 'owner@taskboard.test', 'owner-password-1')
  const page = await (await fetch(`${stack.base}/tasks/1`, { headers: { cookie } })).text()
  assert.match(page, /<button type="submit">Email me a reminder<\/button>/)
  const { body, ...headers } = form({})
  const queued = await fetch(`${stack.base}/tasks/1/remind`, { method: 'POST', redirect: 'manual', headers: { ...headers, cookie }, body })
  assert.equal(queued.headers.get('location'), '/tasks/1?flash=Reminder%20queued.')

  await drainJobs(stack.db, stack.jobDeps)
  const message = stack.smtp.messages.at(-1)
  assert.equal(message.to, 'owner@taskboard.test')
  assert.equal(message.subject, "Reminder: Renew the team's domain")
  assert.match(message.text, /Renew the team's domain is due on 2026-12-15\./)

  const member = await signIn(stack.base, 'member@taskboard.test', 'member-password-1')
  const refused = await fetch(`${stack.base}/tasks/1/remind`, { method: 'POST', redirect: 'manual', headers: { ...headers, cookie: member }, body })
  assert.equal(refused.status, 404, 'another user cannot ask for a reminder of it')
})

test('an export makes the storage bucket when it does not exist yet', async () => {
  stack.s3.buckets.clear()
  const owner = findUserByEmail(stack.db, 'owner@taskboard.test')
  const exportId = requestExport(stack.db, owner.id)
  assert.equal((await runNextJob(stack.db, stack.jobDeps)).outcome, 'done')
  assert.ok(stack.s3.buckets.get('taskboard-exports').has(`exports/${owner.id}/${exportId}.csv`))
})

test('a job that keeps failing is retried, then marked failed with its export', async () => {
  const owner = findUserByEmail(stack.db, 'owner@taskboard.test')
  const exportId = requestExport(stack.db, owner.id)
  const broken = { ...stack.jobDeps, storage: { putObject: async () => Promise.reject(new Error('storage is down')) } }
  const outcomes = []
  for (let i = 0; i < 3; i++) outcomes.push((await runNextJob(stack.db, broken)).outcome)
  assert.deepEqual(outcomes, ['retry', 'retry', 'failed'])
  assert.equal(stack.db.prepare('SELECT status FROM exports WHERE id = ?').get(exportId).status, 'failed')
  assert.equal(stack.db.prepare('SELECT last_error FROM jobs ORDER BY id DESC LIMIT 1').get().last_error, 'storage is down')
  assert.equal(await runNextJob(stack.db, stack.jobDeps), undefined, 'nothing is left pending')
  assert.equal(jobCounts(stack.db).failed, 1)
})
