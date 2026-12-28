import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countTasks, createTask, deleteTask, getTask, listTasks, tasksCsv, updateTask } from '../src/tasks.js'
import { createUser } from '../src/users.js'
import { memoryDb } from './helpers.js'

function setup() {
  const db = memoryDb()
  const owner = createUser(db, { email: 'owner@example.test', password: 'long-enough-1' })
  const other = createUser(db, { email: 'other@example.test', password: 'long-enough-1' })
  return { db, owner, other }
}

test('tasks are listed with the soonest due first and undated ones last', () => {
  const { db, owner } = setup()
  createTask(db, owner.id, { title: 'No date' })
  createTask(db, owner.id, { title: 'Later', due_on: '2027-02-01' })
  createTask(db, owner.id, { title: 'Sooner', due_on: '2027-01-01' })
  assert.deepEqual(
    listTasks(db, owner.id).map((t) => t.title),
    ['Sooner', 'Later', 'No date'],
  )
})

test('sort title lists tasks by title, and an unknown sort is refused', () => {
  const { db, owner } = setup()
  createTask(db, owner.id, { title: 'banana', due_on: '2027-01-01' })
  createTask(db, owner.id, { title: 'Apple' })
  createTask(db, owner.id, { title: 'cherry', due_on: '2026-12-01' })
  assert.deepEqual(listTasks(db, owner.id, { sort: 'title' }).map((t) => t.title), ['Apple', 'banana', 'cherry'])
  assert.throws(() => listTasks(db, owner.id, { sort: 'size' }), /sort must be one of due, title/)
})

test('a status filter lists only tasks with that status', () => {
  const { db, owner } = setup()
  const a = createTask(db, owner.id, { title: 'A' })
  createTask(db, owner.id, { title: 'B' })
  updateTask(db, owner.id, a.id, { status: 'done' })
  assert.deepEqual(listTasks(db, owner.id, { status: 'done' }).map((t) => t.title), ['A'])
  assert.deepEqual(listTasks(db, owner.id, { status: 'open' }).map((t) => t.title), ['B'])
  assert.deepEqual(countTasks(db, owner.id), { open: 1, done: 1 })
  assert.throws(() => listTasks(db, owner.id, { status: 'archived' }), /status must be one of open, done/)
})

test('a task needs a title and a due date written YYYY-MM-DD', () => {
  const { db, owner } = setup()
  assert.throws(() => createTask(db, owner.id, { title: '   ' }), /title is required/)
  assert.throws(() => createTask(db, owner.id, { title: 'x', due_on: '12/01/2026' }), /due_on must be a date/)
  assert.throws(() => createTask(db, owner.id, { title: 'x'.repeat(201) }), /longer than 200/)
  assert.equal(createTask(db, owner.id, { title: '  trimmed  ' }).title, 'trimmed')
})

test('one user never reads, changes or deletes another user\'s task', () => {
  const { db, owner, other } = setup()
  const task = createTask(db, owner.id, { title: 'Mine' })
  assert.equal(getTask(db, other.id, task.id), undefined)
  assert.equal(updateTask(db, other.id, task.id, { status: 'done' }), undefined)
  assert.equal(deleteTask(db, other.id, task.id), false)
  assert.equal(getTask(db, owner.id, task.id).status, 'open')
  assert.equal(deleteTask(db, owner.id, task.id), true)
})

test('the CSV quotes cells that hold a comma, a quote or a line break', () => {
  const csv = tasksCsv([
    { id: 1, title: 'Plain', status: 'open', due_on: null, notes: '' },
    { id: 2, title: 'Commas, here', status: 'done', due_on: '2027-01-01', notes: 'He said "hi"\nthen left' },
  ])
  assert.equal(csv, 'id,title,status,due_on,notes\n1,Plain,open,,\n2,"Commas, here",done,2027-01-01,"He said ""hi""\nthen left"\n')
})
