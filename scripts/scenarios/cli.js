#!/usr/bin/env node
// Validate the scenarios, show one as JSON, and recreate scenario branches
// from main. scenarios/README.md describes the format and the workflow.
//
//   node scripts/scenarios/cli.js validate
//   node scripts/scenarios/cli.js show <name>
//   node scripts/scenarios/cli.js recreate [<name>...] [--base <ref>] [--check] [--push <remote>] [--pin <release>] [--trailer <line>]...
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { git, recreateBranch, ROOT } from './branch.js'
import { loadScenarios } from './load.js'

const SCENARIOS = join(ROOT, 'scenarios')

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

function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: 'string', default: 'main' },
      check: { type: 'boolean', default: false },
      push: { type: 'string' },
      trailer: { type: 'string', multiple: true, default: [] },
      pin: { type: 'string' },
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
        console.log(recreateBranch(scenario, { base: values.base, baseSha, check: values.check, push: values.push, trailers: values.trailer, pin: values.pin }).message)
      } catch (error) {
        failures.push(error.message)
      }
    }
    for (const failure of failures) console.error(failure)
    if (failures.length > 0) process.exit(1)
    return
  }
  throw new Error('usage: cli.js validate | show <name> | recreate [<name>...] [--base <ref>] [--check] [--push <remote>] [--pin <release>] [--trailer <line>]')
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
