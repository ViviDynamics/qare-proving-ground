// The web app: pages behind a password sign-in, and a JSON API under /api
// that takes a bearer token. createApp returns a plain request handler, so the
// tests drive it on an ephemeral port with no network beyond loopback.
import { request as httpRequest } from 'node:http'
import { getExport, listExports, requestExport } from './jobs.js'
import { countTasks, createTask, deleteTask, getTask, listTasks, updateTask, ValidationError } from './tasks.js'
import { authenticate, endSession, findUserByToken, sessionUser, startSession } from './users.js'

const COOKIE = 'taskboard_session'
const MAX_BODY = 64 * 1024

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

function cookies(req) {
  const out = {}
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0) out[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim())
  }
  return out
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw Object.assign(new Error('request body too large'), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readForm(req) {
  return Object.fromEntries(new URLSearchParams(await readBody(req)))
}

async function readJson(req) {
  const text = await readBody(req)
  if (text.trim() === '') return {}
  try {
    const value = JSON.parse(text)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    return value
  } catch {
    throw Object.assign(new Error('the body is not a JSON object'), { status: 400 })
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(body)
}

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(status === 204 ? undefined : `${JSON.stringify(value)}\n`)
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, { location, ...headers })
  res.end()
}

function layout({ title, user, body, flash }) {
  const nav = user
    ? `<nav aria-label="Main">
        <a href="/tasks">Tasks</a>
        <a href="/exports">Exports</a>
        <a href="/account">Account</a>
        <form method="post" action="/signout" class="inline"><button type="submit">Sign out</button></form>
      </nav>
      <p class="who">Signed in as ${escapeHtml(user.email)}</p>`
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Taskboard</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0 auto; max-width: 52rem; padding: 1.5rem; color: #1f2328; background: #fff; }
  header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 1rem; border-bottom: 1px solid #d0d7de; margin-bottom: 1.5rem; }
  header .brand { font-weight: 700; font-size: 1.25rem; color: #1f2328; text-decoration: none; }
  nav { display: flex; gap: 1rem; align-items: baseline; }
  nav a { color: #0550ae; }
  .who { margin-left: auto; color: #57606a; font-size: 0.9rem; }
  .inline { display: inline; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  input, textarea { font: inherit; padding: 0.4rem; width: 100%; max-width: 24rem; box-sizing: border-box; }
  button { font: inherit; padding: 0.4rem 0.9rem; margin-top: 1rem; cursor: pointer; }
  nav button { margin-top: 0; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 0.4rem 0.6rem; border-bottom: 1px solid #d0d7de; }
  .flash { background: #dafbe1; border: 1px solid #4ac26b; padding: 0.6rem; }
  .error { background: #ffebe9; border: 1px solid #ff8182; padding: 0.6rem; }
  .filters a[aria-current="page"] { font-weight: 700; text-decoration: none; color: #1f2328; }
  code { background: #f6f8fa; padding: 0.1rem 0.3rem; }
</style>
</head>
<body>
<header><a class="brand" href="/">Taskboard</a>${nav}</header>
<main>
${flash ? `<p class="flash" role="status">${escapeHtml(flash)}</p>` : ''}
${body}
</main>
</body>
</html>
`
}

function signinPage({ error, email = '', next = '' }) {
  return layout({
    title: 'Sign in',
    body: `<h1>Sign in to Taskboard</h1>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/signin">
  <input type="hidden" name="next" value="${escapeHtml(next)}">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" value="${escapeHtml(email)}" required>
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button>
</form>
<p><a href="/forgot-password">Forgot your password?</a></p>`,
  })
}

function forgotPasswordPage({ sent = false } = {}) {
  return layout({
    title: 'Reset your password',
    body: `<h1>Reset your password</h1>
${sent ? '<p class="flash" role="status">If that address has an account, we have sent it a reset link.</p>' : ''}
<form method="post" action="/forgot-password">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" required>
  <button type="submit">Send reset link</button>
</form>`,
  })
}

function tasksPage({ user, tasks, counts, status, flash }) {
  const filter = (label, value) => {
    const href = value ? `/tasks?status=${value}` : '/tasks'
    const current = (status ?? '') === (value ?? '')
    return `<a href="${href}"${current ? ' aria-current="page"' : ''}>${label}</a>`
  }
  const rows = tasks
    .map(
      (task) => `<tr>
  <td><a href="/tasks/${task.id}">${escapeHtml(task.title)}</a></td>
  <td>${task.due_on ? escapeHtml(task.due_on) : 'No due date'}</td>
  <td>${task.status === 'done' ? 'Done' : 'Open'}</td>
</tr>`,
    )
    .join('\n')
  return layout({
    title: 'Your tasks',
    user,
    flash,
    body: `<h1>Your tasks</h1>
<p class="summary">${counts.open} open, ${counts.done} done</p>
<p class="filters">Show: ${filter('All', '')} ${filter('Open', 'open')} ${filter('Done', 'done')}</p>
<p><a href="/tasks/new">New task</a></p>
${
  tasks.length === 0
    ? '<p>No tasks yet.</p>'
    : `<table>
<thead><tr><th scope="col">Title</th><th scope="col">Due</th><th scope="col">Status</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>`
}`,
  })
}

function newTaskPage({ user, error, values = {} }) {
  return layout({
    title: 'New task',
    user,
    body: `<h1>New task</h1>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/tasks">
  <label for="title">Title</label>
  <input id="title" name="title" value="${escapeHtml(values.title)}">
  <label for="due_on">Due date</label>
  <input id="due_on" name="due_on" type="date" value="${escapeHtml(values.due_on)}">
  <label for="notes">Notes</label>
  <textarea id="notes" name="notes" rows="4">${escapeHtml(values.notes)}</textarea>
  <button type="submit">Create task</button>
</form>`,
  })
}

function taskPage({ user, task, flash }) {
  const action =
    task.status === 'done'
      ? `<form method="post" action="/tasks/${task.id}/reopen"><button type="submit">Reopen</button></form>`
      : `<form method="post" action="/tasks/${task.id}/complete"><button type="submit">Mark as done</button></form>`
  return layout({
    title: task.title,
    user,
    flash,
    body: `<h1>${escapeHtml(task.title)}</h1>
<dl>
  <dt>Status</dt><dd>${task.status === 'done' ? 'Done' : 'Open'}</dd>
  <dt>Due</dt><dd>${task.due_on ? escapeHtml(task.due_on) : 'No due date'}</dd>
  <dt>Notes</dt><dd>${task.notes ? escapeHtml(task.notes) : 'No notes'}</dd>
</dl>
${action}
<form method="post" action="/tasks/${task.id}/delete"><button type="submit">Delete task</button></form>
<p><a href="/tasks">Back to your tasks</a></p>`,
  })
}

function exportsPage({ user, exports, flash }) {
  const label = { queued: 'Queued', ready: 'Ready', failed: 'Failed' }
  const rows = exports
    .map(
      (item) => `<tr>
  <td>Export ${item.id}</td>
  <td>${escapeHtml(item.created_at)}</td>
  <td>${label[item.status]}</td>
  <td>${item.status === 'ready' ? `<a href="/exports/${item.id}/download">Download</a>` : ''}</td>
</tr>`,
    )
    .join('\n')
  return layout({
    title: 'Exports',
    user,
    flash,
    body: `<h1>Exports</h1>
<p>An export writes every task you have to a CSV file. We email you a link when it is ready.</p>
<form method="post" action="/exports"><button type="submit">Export my tasks</button></form>
${
  exports.length === 0
    ? '<p>No exports yet.</p>'
    : `<table>
<thead><tr><th scope="col">Export</th><th scope="col">Requested</th><th scope="col">Status</th><th scope="col">File</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>`
}`,
  })
}

function accountPage({ user }) {
  return layout({
    title: 'Account',
    user,
    body: `<h1>Account</h1>
<dl>
  <dt>Name</dt><dd>${escapeHtml(user.name)}</dd>
  <dt>Email</dt><dd>${escapeHtml(user.email)}</dd>
  <dt>API token</dt><dd><code>${escapeHtml(user.api_token)}</code></dd>
</dl>
<p>Send the token as <code>Authorization: Bearer &lt;token&gt;</code> to the JSON API under <code>/api</code>.</p>`,
  })
}

function notFound(res, user) {
  send(res, 404, layout({ title: 'Not found', user, body: '<h1>Page not found</h1><p><a href="/tasks">Back to your tasks</a></p>' }))
}

/** A local path to return to after sign-in; anything else is the task list. */
function safeNext(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/tasks'
}

/** Hand a request to the mail catcher as it came, and its answer back. */
function proxy(req, res, base) {
  const target = new URL(req.url, base)
  const upstream = httpRequest(target, { method: req.method, headers: { ...req.headers, host: target.host } }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers)
    answer.pipe(res)
  })
  upstream.on('error', (error) => json(res, 502, { error: `the mail catcher did not answer: ${error.message}` }))
  req.pipe(upstream)
}

function taskJson(task) {
  return { id: task.id, title: task.title, notes: task.notes, status: task.status, due_on: task.due_on, created_at: task.created_at }
}

async function api(req, res, url, { db }) {
  const auth = String(req.headers.authorization ?? '')
  const user = auth.startsWith('Bearer ') ? findUserByToken(db, auth.slice(7).trim()) : undefined
  if (!user) return json(res, 401, { error: 'unauthorized' })
  const path = url.pathname
  if (path === '/api/me' && req.method === 'GET') return json(res, 200, { id: user.id, email: user.email, name: user.name })
  if (path === '/api/tasks' && req.method === 'GET') {
    const status = url.searchParams.get('status') ?? undefined
    return json(res, 200, { tasks: listTasks(db, user.id, { status }).map(taskJson) })
  }
  if (path === '/api/tasks' && req.method === 'POST') {
    const task = createTask(db, user.id, await readJson(req))
    return json(res, 201, { task: taskJson(task) })
  }
  const match = /^\/api\/tasks\/(\d+)$/.exec(path)
  if (match) {
    const id = Number(match[1])
    if (req.method === 'GET') {
      const task = getTask(db, user.id, id)
      return task ? json(res, 200, { task: taskJson(task) }) : json(res, 404, { error: 'not found' })
    }
    if (req.method === 'PATCH') {
      const task = updateTask(db, user.id, id, await readJson(req))
      return task ? json(res, 200, { task: taskJson(task) }) : json(res, 404, { error: 'not found' })
    }
    if (req.method === 'DELETE') return deleteTask(db, user.id, id) ? json(res, 204) : json(res, 404, { error: 'not found' })
    return json(res, 405, { error: 'method not allowed' })
  }
  if (path === '/api/exports' && req.method === 'POST') return json(res, 202, { export: { id: requestExport(db, user.id), status: 'queued' } })
  return json(res, 404, { error: 'not found' })
}

/**
 * The request handler. deps: db, storage (for downloads), mailCatcherUrl
 * (optional), ready() (optional: health answers 503 while it is false).
 */
export function createApp(deps) {
  const { db } = deps
  const ready = deps.ready ?? (() => true)
  return async function handle(req, res) {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://localhost')
    } catch {
      return json(res, 400, { error: 'the request path cannot be read' })
    }
    const path = url.pathname
    try {
      if (path === '/up') {
        return ready() ? json(res, 200, { status: 'ok' }) : json(res, 503, { status: 'starting' })
      }
      if (deps.mailCatcherUrl && (path === '/mailpit' || path.startsWith('/mailpit/'))) return proxy(req, res, deps.mailCatcherUrl)
      if (path.startsWith('/api/')) return await api(req, res, url, deps)

      const sessionId = cookies(req)[COOKIE]
      const user = sessionUser(db, sessionId)

      if (path === '/signin' && req.method === 'GET') {
        if (user) return redirect(res, '/tasks')
        return send(res, 200, signinPage({ next: url.searchParams.get('next') ?? '' }))
      }
      if (path === '/signin' && req.method === 'POST') {
        const form = await readForm(req)
        const signedIn = authenticate(db, form.email, form.password)
        if (!signedIn) return send(res, 401, signinPage({ error: 'Email or password is incorrect.', email: form.email, next: form.next }))
        const id = startSession(db, signedIn.id)
        return redirect(res, safeNext(form.next), { 'set-cookie': `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax` })
      }
      if (path === '/forgot-password' && req.method === 'GET') return send(res, 200, forgotPasswordPage())
      if (path === '/forgot-password' && req.method === 'POST') {
        // The same answer for any address, so the page tells nobody which ones
        // have an account. The reset mail itself comes in a later change.
        await readForm(req)
        return send(res, 200, forgotPasswordPage({ sent: true }))
      }
      if (path === '/signout' && req.method === 'POST') {
        endSession(db, sessionId)
        return redirect(res, '/signin', { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` })
      }

      // Every other page needs a signed-in user.
      if (!user) {
        if (req.method !== 'GET') return send(res, 401, signinPage({ error: 'Sign in to continue.' }))
        return redirect(res, `/signin?next=${encodeURIComponent(path + url.search)}`)
      }
      const flash = url.searchParams.get('flash') ?? undefined

      if (path === '/' && req.method === 'GET') return redirect(res, '/tasks')
      if (path === '/tasks' && req.method === 'GET') {
        const raw = url.searchParams.get('status')
        const status = raw === 'open' || raw === 'done' ? raw : undefined
        return send(res, 200, tasksPage({ user, tasks: listTasks(db, user.id, { status }), counts: countTasks(db, user.id), status, flash }))
      }
      if (path === '/tasks/new' && req.method === 'GET') return send(res, 200, newTaskPage({ user }))
      if (path === '/tasks' && req.method === 'POST') {
        const form = await readForm(req)
        try {
          const task = createTask(db, user.id, form)
          return redirect(res, `/tasks/${task.id}?flash=${encodeURIComponent('Task created.')}`)
        } catch (error) {
          if (!(error instanceof ValidationError)) throw error
          const message = error.message === 'title is required' ? 'Title is required.' : `${error.message[0].toUpperCase()}${error.message.slice(1)}.`
          return send(res, 422, newTaskPage({ user, error: message, values: form }))
        }
      }
      const taskMatch = /^\/tasks\/(\d+)(?:\/(complete|reopen|delete))?$/.exec(path)
      if (taskMatch) {
        const [, id, verb] = taskMatch
        const task = getTask(db, user.id, id)
        if (!task) return notFound(res, user)
        if (!verb && req.method === 'GET') return send(res, 200, taskPage({ user, task, flash }))
        if (verb && req.method === 'POST') {
          if (verb === 'delete') {
            deleteTask(db, user.id, id)
            return redirect(res, `/tasks?flash=${encodeURIComponent('Task deleted.')}`)
          }
          updateTask(db, user.id, id, { status: verb === 'complete' ? 'done' : 'open' })
          const message = verb === 'complete' ? 'Task marked as done.' : 'Task reopened.'
          return redirect(res, `/tasks/${id}?flash=${encodeURIComponent(message)}`)
        }
      }
      if (path === '/exports' && req.method === 'GET') return send(res, 200, exportsPage({ user, exports: listExports(db, user.id), flash }))
      if (path === '/exports' && req.method === 'POST') {
        requestExport(db, user.id)
        return redirect(res, `/exports?flash=${encodeURIComponent('Export queued. We will email you when it is ready.')}`)
      }
      const download = /^\/exports\/(\d+)\/download$/.exec(path)
      if (download && req.method === 'GET') {
        const item = getExport(db, user.id, download[1])
        if (!item || item.status !== 'ready') return notFound(res, user)
        const bytes = await deps.storage.getObject(item.object_key)
        if (!bytes) return notFound(res, user)
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="taskboard-export-${item.id}.csv"` })
        return res.end(bytes)
      }
      if (path === '/account' && req.method === 'GET') return send(res, 200, accountPage({ user }))
      return notFound(res, user)
    } catch (error) {
      if (error instanceof ValidationError) return json(res, 422, { error: error.message })
      const status = error.status ?? 500
      if (status === 500) console.error(error)
      if (path.startsWith('/api/')) return json(res, status, { error: status === 500 ? 'internal error' : error.message })
      return send(res, status, layout({ title: 'Error', body: `<h1>Something went wrong</h1><p>${escapeHtml(status === 500 ? 'The server failed.' : error.message)}</p>` }))
    }
  }
}
