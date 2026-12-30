// Tasks belong to one user. Every read and write here is scoped to its owner,
// so one user never sees another's tasks.

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** A date written YYYY-MM-DD that names a day the calendar has: not 2026-02-30. */
function isRealDay(value) {
  if (!DATE.test(value)) return false
  const day = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value
}
export const STATUSES = ['open', 'done']

export class ValidationError extends Error {}

function clean(fields, { partial }) {
  const out = {}
  if (!partial || fields.title !== undefined) {
    const title = String(fields.title ?? '').trim()
    if (title === '') throw new ValidationError('title is required')
    if (title.length > 200) throw new ValidationError('title is longer than 200 characters')
    out.title = title
  }
  if (fields.notes !== undefined) out.notes = String(fields.notes)
  if (fields.due_on !== undefined && fields.due_on !== null && fields.due_on !== '') {
    if (!isRealDay(String(fields.due_on))) throw new ValidationError('due_on must be a date written YYYY-MM-DD')
    out.due_on = String(fields.due_on)
  } else if (fields.due_on === null || fields.due_on === '') {
    out.due_on = null
  }
  if (fields.status !== undefined) {
    if (!STATUSES.includes(fields.status)) throw new ValidationError(`status must be one of ${STATUSES.join(', ')}`)
    out.status = fields.status
  }
  return out
}

export function listTasks(db, ownerId, { status } = {}) {
  if (status !== undefined && !STATUSES.includes(status)) throw new ValidationError(`status must be one of ${STATUSES.join(', ')}`)
  const where = status ? 'AND status = ?' : ''
  const args = status ? [ownerId, status] : [ownerId]
  // Open tasks with a due date first, soonest first; then the rest, newest first.
  return db
    .prepare(
      `SELECT id, title, notes, status, due_on, created_at FROM tasks WHERE owner_id = ? ${where}
       ORDER BY due_on IS NULL, due_on, id DESC`,
    )
    .all(...args)
}

export function getTask(db, ownerId, id) {
  return db.prepare('SELECT id, title, notes, status, due_on, created_at FROM tasks WHERE owner_id = ? AND id = ?').get(ownerId, Number(id))
}

export function createTask(db, ownerId, fields) {
  const task = clean(fields, { partial: false })
  const result = db
    .prepare('INSERT INTO tasks (owner_id, title, notes, status, due_on) VALUES (?, ?, ?, ?, ?)')
    .run(ownerId, task.title, task.notes ?? '', task.status ?? 'open', task.due_on ?? null)
  return getTask(db, ownerId, Number(result.lastInsertRowid))
}

export function updateTask(db, ownerId, id, fields) {
  const existing = getTask(db, ownerId, id)
  if (!existing) return undefined
  const changes = clean(fields, { partial: true })
  const next = { ...existing, ...changes }
  db.prepare('UPDATE tasks SET title = ?, notes = ?, status = ?, due_on = ? WHERE owner_id = ? AND id = ?').run(
    next.title,
    next.notes,
    next.status,
    next.due_on,
    ownerId,
    existing.id,
  )
  return getTask(db, ownerId, existing.id)
}

export function deleteTask(db, ownerId, id) {
  return db.prepare('DELETE FROM tasks WHERE owner_id = ? AND id = ?').run(ownerId, Number(id)).changes > 0
}

export function countTasks(db, ownerId) {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM tasks WHERE owner_id = ? GROUP BY status').all(ownerId)
  const counts = { open: 0, done: 0 }
  for (const row of rows) counts[row.status] = Number(row.n)
  return counts
}

/** The tasks as CSV, one row per task, with a header. */
export function tasksCsv(tasks) {
  const cell = (value) => {
    const text = value === null || value === undefined ? '' : String(value)
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  const lines = ['id,title,status,due_on,notes']
  for (const task of tasks) lines.push([task.id, task.title, task.status, task.due_on, task.notes].map(cell).join(','))
  return `${lines.join('\n')}\n`
}
