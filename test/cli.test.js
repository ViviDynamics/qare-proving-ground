import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { startStack } from './helpers.js'

let stack
before(async () => {
  stack = await startStack()
})
after(() => stack.close())

test('seed plants the QA users and tasks once, and a second run changes nothing', async () => {
  assert.deepEqual(await stack.cli('seed'), { code: 0, out: 'seeded owner@taskboard.test with 4 tasks\nseeded member@taskboard.test with 1 task\n', err: '' })
  assert.deepEqual(await stack.cli('seed'), { code: 0, out: 'exists owner@taskboard.test\nexists member@taskboard.test\n', err: '' })
})

test('tasks:list --status open prints only the open tasks, soonest due first', async () => {
  const { code, out } = await stack.cli('tasks:list', 'owner@taskboard.test', '--status', 'open')
  assert.equal(code, 0)
  assert.equal(
    out,
    ["#1  [open]  due 2026-12-15  Renew the team's domain", '#2  [open]  due 2027-01-10  Write the release notes', '#3  [open]  no due date  Order new laptop chargers', ''].join('\n'),
  )
})

test('tasks:list --status done prints only the done tasks', async () => {
  const { code, out } = await stack.cli('tasks:list', 'owner@taskboard.test', '--status', 'done')
  assert.equal(code, 0)
  assert.equal(out, '#4  [done]  no due date  Book the room for the planning day\n')
})

test('tasks:list without a status prints every task, done ones included', async () => {
  const { out } = await stack.cli('tasks:list', 'owner@taskboard.test')
  assert.equal(out.trim().split('\n').length, 4)
  assert.match(out, /\[done\] {2}no due date {2}Book the room for the planning day/)
})

test('user:add creates a user who can then be given tasks', async () => {
  assert.deepEqual(await stack.cli('user:add', 'new@taskboard.test', '--password', 'new-password-1', '--name', 'New'), {
    code: 0,
    out: 'created user new@taskboard.test (id 3)\n',
    err: '',
  })
  assert.equal((await stack.cli('tasks:list', 'new@taskboard.test')).out, 'No tasks.\n')
  assert.equal((await stack.cli('tasks:add', 'new@taskboard.test', 'First one', '--due', '2027-05-05')).code, 0)
  assert.match((await stack.cli('tasks:list', 'new@taskboard.test')).out, /due 2027-05-05 {2}First one/)
})

test('a command for a user who does not exist exits 1 and says so', async () => {
  assert.deepEqual(await stack.cli('tasks:list', 'ghost@taskboard.test'), { code: 1, out: '', err: 'error: no user with email ghost@taskboard.test\n' })
})

test('an unknown command exits 2 and prints the usage', async () => {
  const { code, err } = await stack.cli('tasks:explode')
  assert.equal(code, 2)
  assert.match(err, /^unknown command: tasks:explode\n\nUsage: taskboard <command>/)
})

test('jobs:run runs every pending job and says what each did', async () => {
  assert.equal((await stack.cli('jobs:run')).out, 'No pending jobs.\n')
  stack.db.prepare('INSERT INTO exports (user_id) VALUES (1)').run()
  stack.db.prepare("INSERT INTO jobs (kind, payload) VALUES ('export', '{\"exportId\":1}')").run()
  assert.deepEqual(await stack.cli('jobs:run'), { code: 0, out: 'job 1 (export): done\n', err: '' })
  assert.equal(stack.smtp.messages.length, 1)
})

test('stats prints users, task counts and job counts as JSON', async () => {
  const { out } = await stack.cli('stats')
  assert.deepEqual(JSON.parse(out), { users: 3, tasks: { open: 5, done: 1 }, jobs: { pending: 0, running: 0, done: 1, failed: 0 } })
})

test('the taskboard executable runs a command against the database DATABASE_PATH names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'taskboard-cli-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (...args) =>
    promisify(execFile)(process.execPath, [join(import.meta.dirname, '..', 'bin', 'taskboard.js'), ...args], { env: { ...process.env, DATABASE_PATH: join(dir, 'cli.db') } })
  assert.match((await run('seed')).stdout, /seeded owner@taskboard.test with 4 tasks/)
  assert.match((await run('tasks:list', 'member@taskboard.test')).stdout, /Review the onboarding checklist/)
  await assert.rejects(run('nope'), (error) => error.code === 2 && /unknown command: nope/.test(error.stderr))
})
