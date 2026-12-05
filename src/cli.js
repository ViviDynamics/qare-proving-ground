// The command line: manage users and tasks, run pending jobs, seed QA data.
// runCli takes its streams and services, so the tests run it in process.
import { parseArgs } from 'node:util'
import { drainJobs, jobCounts } from './jobs.js'
import { countTasks, createTask, listTasks } from './tasks.js'
import { createUser, findUserByEmail } from './users.js'

export const USAGE = `Usage: taskboard <command> [options]

Commands:
  user:add <email> --password <password> [--name <name>]   create a user
  tasks:list <email> [--status open|done]                 list a user's tasks
  tasks:add <email> <title> [--due YYYY-MM-DD]            add a task for a user
  jobs:run                                                run every pending background job
  stats                                                   print counts as JSON
  seed                                                    plant the QA users and tasks (safe to run twice)
  help                                                    print this message
`

// The QA data. Every value here exists only in QA; QA.md and
// .qa/fixtures/users.yml describe the same users.
export const SEED = {
  users: [
    {
      email: 'owner@taskboard.test',
      name: 'Olive Owner',
      password: 'owner-password-1',
      token: 'tb_qa_owner_token',
      tasks: [
        { title: "Renew the team's domain", due_on: '2026-12-15' },
        { title: 'Write the release notes', due_on: '2027-01-10' },
        { title: 'Order new laptop chargers' },
        { title: 'Book the room for the planning day', status: 'done' },
      ],
    },
    {
      email: 'member@taskboard.test',
      name: 'Max Member',
      password: 'member-password-1',
      token: 'tb_qa_member_token',
      tasks: [{ title: 'Review the onboarding checklist', due_on: '2026-12-20' }],
    },
  ],
}

function seed(db) {
  const lines = []
  for (const spec of SEED.users) {
    let user = findUserByEmail(db, spec.email)
    if (user) {
      lines.push(`exists ${spec.email}`)
      continue
    }
    user = createUser(db, spec)
    db.prepare('UPDATE users SET api_token = ? WHERE id = ?').run(spec.token, user.id)
    for (const task of spec.tasks) createTask(db, user.id, task)
    lines.push(`seeded ${spec.email} with ${spec.tasks.length} task${spec.tasks.length === 1 ? '' : 's'}`)
  }
  return lines
}

function userOrFail(db, email) {
  const user = findUserByEmail(db, email)
  if (!user) throw new Error(`no user with email ${email}`)
  return user
}

/** Run one command. Returns the exit code. */
export async function runCli(argv, { db, jobDeps, out = process.stdout, err = process.stderr }) {
  const print = (line) => out.write(`${line}\n`)
  const [command, ...rest] = argv
  let parsed
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { password: { type: 'string' }, name: { type: 'string' }, status: { type: 'string' }, due: { type: 'string' } },
    })
  } catch (error) {
    err.write(`${error.message}\n\n${USAGE}`)
    return 2
  }
  const { values, positionals } = parsed
  try {
    switch (command) {
      case undefined:
      case 'help':
      case '--help':
        out.write(USAGE)
        return 0
      case 'user:add': {
        if (positionals.length !== 1 || !values.password) throw Object.assign(new Error('user:add needs an email and --password'), { usage: true })
        const user = createUser(db, { email: positionals[0], name: values.name, password: values.password })
        print(`created user ${user.email} (id ${user.id})`)
        return 0
      }
      case 'tasks:list': {
        if (positionals.length !== 1) throw Object.assign(new Error('tasks:list needs an email'), { usage: true })
        const user = userOrFail(db, positionals[0])
        const tasks = listTasks(db, user.id, { status: values.status })
        if (tasks.length === 0) print('No tasks.')
        for (const task of tasks) print(`#${task.id}  [${task.status}]  ${task.due_on ? `due ${task.due_on}` : 'no due date'}  ${task.title}`)
        return 0
      }
      case 'tasks:add': {
        if (positionals.length !== 2) throw Object.assign(new Error('tasks:add needs an email and a title'), { usage: true })
        const user = userOrFail(db, positionals[0])
        const task = createTask(db, user.id, { title: positionals[1], due_on: values.due })
        print(`created task #${task.id} for ${user.email}`)
        return 0
      }
      case 'jobs:run': {
        const results = await drainJobs(db, jobDeps)
        if (results.length === 0) print('No pending jobs.')
        for (const result of results) print(`job ${result.id} (${result.kind}): ${result.outcome}${result.error ? `: ${result.error}` : ''}`)
        return results.some((result) => result.outcome === 'failed') ? 1 : 0
      }
      case 'stats': {
        const users = db.prepare('SELECT id FROM users').all()
        const tasks = { open: 0, done: 0 }
        for (const user of users) {
          const counts = countTasks(db, user.id)
          tasks.open += counts.open
          tasks.done += counts.done
        }
        print(JSON.stringify({ users: users.length, tasks, jobs: jobCounts(db) }))
        return 0
      }
      case 'seed':
        for (const line of seed(db)) print(line)
        return 0
      default:
        err.write(`unknown command: ${command}\n\n${USAGE}`)
        return 2
    }
  } catch (error) {
    err.write(`error: ${error.message}\n${error.usage ? `\n${USAGE}` : ''}`)
    return error.usage ? 2 : 1
  }
}
