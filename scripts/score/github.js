// The GitHub calls the scorer makes, through the gh CLI (on every
// GitHub-hosted runner, and wherever a person runs the scorer). Each call
// names the token it runs with: reads take the workflow's own token, while
// the writes that must start workflows (a pushed branch, an opened pull
// request) take the scorer's token, since GitHub starts no workflow for an
// event the workflow's own token caused.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export function tokens() {
  const read = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!read) throw new Error('set GH_TOKEN to a token that can read this repository and its workflow runs')
  return { read, write: process.env.SCORER_TOKEN || read }
}

export async function gh(args, { token, input } = {}) {
  try {
    const child = run('gh', args, { env: { ...process.env, GH_TOKEN: token }, maxBuffer: 64 * 1024 * 1024 })
    if (input !== undefined) {
      child.child.stdin.end(input)
    }
    const { stdout } = await child
    return stdout
  } catch (error) {
    const err = new Error(`gh ${args.slice(0, 3).join(' ')}: ${String(error.stderr || error.message).trim()}`)
    err.stderr = String(error.stderr ?? '')
    throw err
  }
}

/** A REST call: GET by default, a JSON body for anything else. */
export async function api(path, { method = 'GET', body, token } = {}) {
  const args = ['api', '-X', method, path, '-H', 'Accept: application/vnd.github+json']
  if (body !== undefined) args.push('--input', '-')
  const out = await gh(args, { token, input: body === undefined ? undefined : JSON.stringify(body) })
  return out.trim() === '' ? null : JSON.parse(out)
}

/** Every item of a paginated list. */
export async function list(path, { token } = {}) {
  const out = await gh(['api', '--paginate', path, '--jq', '.[]'], { token })
  return out
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

export function isNotFound(error) {
  return /HTTP 404|Not Found/.test(error.stderr ?? error.message)
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
