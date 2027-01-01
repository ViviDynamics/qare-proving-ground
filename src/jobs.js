// The background job queue. The web server only enqueues; the worker
// (src/worker.js) or the CLI (taskboard jobs:run) runs what is pending.
// Two kinds of job: export, which writes a user's tasks as CSV to object
// storage and mails them a link, and reminder, which mails a task's owner a
// reminder of it.
import { exportReadyMessage, reminderMessage } from './mail.js'
import { getTask, listTasks, tasksCsv } from './tasks.js'
import { findUserById } from './users.js'

const MAX_ATTEMPTS = 3

export function enqueue(db, kind, payload) {
  const result = db.prepare('INSERT INTO jobs (kind, payload) VALUES (?, ?)').run(kind, JSON.stringify(payload))
  return Number(result.lastInsertRowid)
}

export function requestExport(db, userId) {
  const result = db.prepare('INSERT INTO exports (user_id) VALUES (?)').run(userId)
  const exportId = Number(result.lastInsertRowid)
  enqueue(db, 'export', { exportId })
  return exportId
}

/** Queue a reminder of one of the user's tasks, mailed to the user. */
export function requestReminder(db, userId, taskId) {
  return enqueue(db, 'reminder', { userId, taskId: Number(taskId) })
}

export function listExports(db, userId) {
  return db.prepare('SELECT id, status, object_key, row_count, created_at FROM exports WHERE user_id = ? ORDER BY id DESC').all(userId)
}

export function getExport(db, userId, id) {
  return db.prepare('SELECT id, status, object_key, row_count, created_at FROM exports WHERE user_id = ? AND id = ?').get(userId, Number(id))
}

async function runExport(db, { exportId }, deps) {
  const row = db.prepare('SELECT id, user_id FROM exports WHERE id = ?').get(exportId)
  if (!row) throw new Error(`export ${exportId} does not exist`)
  const user = findUserById(db, row.user_id)
  const tasks = listTasks(db, user.id)
  const key = `exports/${user.id}/${exportId}.csv`
  // The bucket may not exist yet: the app starts whether or not storage answers.
  await deps.storage.ensureBucket?.()
  await deps.storage.putObject(key, tasksCsv(tasks), 'text/csv; charset=utf-8')
  db.prepare("UPDATE exports SET status = 'ready', object_key = ?, row_count = ? WHERE id = ?").run(key, tasks.length, exportId)
  const link = `${deps.publicUrl.replace(/\/$/, '')}/exports/${exportId}/download`
  await deps.sendMail(exportReadyMessage({ to: user.email, link, rows: tasks.length }))
}

async function runReminder(db, { userId, taskId }, deps) {
  const user = findUserById(db, userId)
  const task = user && getTask(db, user.id, taskId)
  // A task deleted since the reminder was asked for needs no reminder.
  if (!task) return
  await deps.sendMail(reminderMessage({ to: user.email, task }))
}

const HANDLERS = { export: runExport, reminder: runReminder }

/**
 * Run the oldest pending job, if any. Returns what happened, so the worker
 * and the CLI can say so: undefined when nothing was pending.
 */
export async function runNextJob(db, deps) {
  const job = db.prepare("SELECT id, kind, payload, attempts FROM jobs WHERE status = 'pending' ORDER BY id LIMIT 1").get()
  if (!job) return undefined
  // Claim it: another worker that read the same row loses the update.
  const claimed = db.prepare("UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ? AND status = 'pending'").run(job.id)
  if (claimed.changes === 0) return { id: job.id, kind: job.kind, outcome: 'taken' }
  const handler = HANDLERS[job.kind]
  try {
    if (!handler) throw new Error(`no handler for job kind ${job.kind}`)
    await handler(db, JSON.parse(job.payload), deps)
    db.prepare("UPDATE jobs SET status = 'done', finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(job.id)
    return { id: job.id, kind: job.kind, outcome: 'done' }
  } catch (error) {
    const attempts = Number(job.attempts) + 1
    const final = attempts >= MAX_ATTEMPTS || !handler
    db.prepare('UPDATE jobs SET status = ?, last_error = ? WHERE id = ?').run(final ? 'failed' : 'pending', String(error.message), job.id)
    if (final && job.kind === 'export') {
      db.prepare("UPDATE exports SET status = 'failed' WHERE id = ?").run(JSON.parse(job.payload).exportId)
    }
    return { id: job.id, kind: job.kind, outcome: final ? 'failed' : 'retry', error: String(error.message) }
  }
}

/** Run jobs until none is pending. */
export async function drainJobs(db, deps) {
  const results = []
  for (let result = await runNextJob(db, deps); result !== undefined; result = await runNextJob(db, deps)) {
    results.push(result)
    if (result.outcome === 'retry' || result.outcome === 'taken') break
  }
  return results
}

export function jobCounts(db) {
  const counts = { pending: 0, running: 0, done: 0, failed: 0 }
  for (const row of db.prepare('SELECT status, COUNT(*) AS n FROM jobs GROUP BY status').all()) counts[row.status] = Number(row.n)
  return counts
}
