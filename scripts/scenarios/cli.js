#!/usr/bin/env node
// Validate the scenarios, show one as JSON, and recreate scenario branches
// from main. scenarios/README.md describes the format and the workflow.
//
//   node scripts/scenarios/cli.js validate
//   node scripts/scenarios/cli.js show <name>
//   node scripts/scenarios/cli.js recreate [<name>...] [--base <ref>] [--check] [--push <remote>] [--trailer <line>]...
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { loadScenarios } from './load.js'

const ROOT = resolve(import.meta.dirname, '../..')
const SCENARIOS = join(ROOT, 'scenarios')

function git(args, { cwd = ROOT } = {}) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (error) {
    throw new Error(`git ${args.join(' ')}: ${String(error.stderr || error.message).trim()}`)
  }
}

function loadAll() {
  const { scenarios, errors } = loadScenarios(SCENARIOS)
  if (errors.length > 0) {
    for (const error of errors) console.error(error.message)
    console.error(`${errors.length} scenario${errors.length === 1 ? '' : 's'} did not validate`)
    process.exit(1)
  }
  return scenarios
}

function pick(scenarios, names) {
  if (names.length === 0) return scenarios
  return names.map((name) => {
    const found = scenarios.find((s) => s.name === name)
    if (!found) throw new Error(`no scenario named ${name} (there are: ${scenarios.map((s) => s.name).join(', ')})`)
    return found
  })
}

/**
 * Recreate one scenario's branch: main (or --base) with the scenario's patch
 * applied, committed in a temporary worktree so the caller's checkout is never
 * touched. --check only proves the patch still applies.
 */
function recreate(scenario, { base, baseSha, check, push, trailers }) {
  const dir = mkdtempSync(join(tmpdir(), `scenario-${scenario.name}-`))
  try {
    git(['worktree', 'add', '--detach', '--quiet', dir, baseSha])
    try {
      git(['apply', '--index', '--whitespace=nowarn', scenario.patch], { cwd: dir })
    } catch (error) {
      throw new Error(`scenario ${scenario.name}: its patch no longer applies to ${base}; regenerate scenarios/${scenario.name}/${scenario.patch.split('/').at(-1)}\n${error.message}`)
    }
    if (check) return `${scenario.name}: applies to ${base}`
    const message = [
      scenario.pullRequest.title,
      '',
      `The ${scenario.name} scenario (scenarios/${scenario.name}/scenario.yml), recreated from ${base} by scripts/scenarios/cli.js.`,
      ...(trailers.length > 0 ? ['', ...trailers] : []),
    ].join('\n')
    git(['commit', '--quiet', '--no-verify', '-m', message], { cwd: dir })
    const sha = git(['rev-parse', 'HEAD'], { cwd: dir })
    git(['branch', '--force', scenario.branch, sha])
    if (push) git(['push', '--quiet', '--force', push, `${sha}:refs/heads/${scenario.branch}`])
    return `${scenario.name}: ${scenario.branch} at ${sha.slice(0, 12)}${push ? `, pushed to ${push}` : ''}`
  } finally {
    try {
      git(['worktree', 'remove', '--force', dir])
    } catch {
      rmSync(dir, { recursive: true, force: true })
      git(['worktree', 'prune'])
    }
  }
}

function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string', default: 'main' },
      check: { type: 'boolean', default: false },
      push: { type: 'string' },
      trailer: { type: 'string', multiple: true, default: [] },
    },
  })
  const [command, ...names] = positionals
  if (command === 'validate') {
    const scenarios = loadAll()
    const criteria = scenarios.reduce((n, s) => n + s.issue.criteria.length, 0)
    console.log(`${scenarios.length} scenarios, ${criteria} criteria, every one with its expectation`)
    return
  }
  if (command === 'show') {
    if (names.length !== 1) throw new Error('show takes one scenario name')
    console.log(JSON.stringify(pick(loadAll(), names)[0], null, 2))
    return
  }
  if (command === 'recreate') {
    if (values.check && values.push) throw new Error('--check pushes nothing; leave out --push')
    const scenarios = pick(loadAll(), names)
    const baseSha = git(['rev-parse', '--verify', `${values.base}^{commit}`])
    const failures = []
    for (const scenario of scenarios) {
      try {
        console.log(recreate(scenario, { base: values.base, baseSha, check: values.check, push: values.push, trailers: values.trailer }))
      } catch (error) {
        failures.push(error.message)
      }
    }
    for (const failure of failures) console.error(failure)
    if (failures.length > 0) process.exit(1)
    return
  }
  throw new Error('usage: cli.js validate | show <name> | recreate [<name>...] [--base <ref>] [--check] [--push <remote>] [--trailer <line>]')
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
