#!/usr/bin/env node
// Score a qare release against the scenarios. results/README.md describes
// the scoring; .github/workflows/score.yml runs it for every release.
//
//   node scripts/score/cli.js prepare [--release <tag>] [--scenarios "<name> ..."] [--concurrency <n>] [--repeats <n>] [--event <name>]
//   node scripts/score/cli.js base
//   node scripts/score/cli.js run <name> --release <tag> [--repeat <k>] [--repeats <n>] [--base-sha <sha>] --out-dir <dir>
//   node scripts/score/cli.js all --release <tag> [--scenarios "<name> ..."] [--concurrency <n>] [--repeats <n>] --out-dir <dir>
//   node scripts/score/cli.js render --release <tag> --records <dir> [--repeats <n>] [--trigger <text>] [--concurrency <n>]
//
// Each scenario runs --repeats times (3 unless told otherwise), one run after
// another, and leaves a record per run: <dir>/<name>.<repeat>.json. render
// scores each criterion and verdict by the majority of a scenario's runs.
// `run` makes one run (--repeat, 1 unless named) and closes the scenario's
// pull request after the last; `base` prints the main commit all of a
// scenario's runs start from, for --base-sha.
//   node scripts/score/cli.js publish --release <tag>
//
// GH_TOKEN reads (the workflow's own token); SCORER_TOKEN writes what must
// start workflows: the scenario branches, which change the QARE workflow, and
// the pull requests. Run by hand, GH_TOKEN alone does both.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { git, RELEASE, ROOT } from '../scenarios/branch.js'
import { loadScenarios } from '../scenarios/load.js'
import { changesSince, missingRecord, newestPublished, scoreRuns, uncovered } from './compare.js'
import { api, sleep, tokens as readTokens } from './github.js'
import { renderData, renderPage, tableRow, updateTable } from './render.js'
import { resolveBase, runOnce, runScenario } from './run.js'

const REPO = process.env.GITHUB_REPOSITORY || 'ViviDynamics/qare-proving-ground'
const QARE = 'ViviDynamics/qare'
const RESULTS = join(ROOT, 'results')
const DEFAULT_CONCURRENCY = 2
const DEFAULT_REPEATS = 3
// score.yml has one step per run, up to this many: raise both together.
const MAX_REPEATS = 5

function scenariosOrExit() {
  const { scenarios, errors } = loadScenarios(join(ROOT, 'scenarios'))
  if (errors.length > 0) {
    for (const error of errors) console.error(error.message)
    process.exit(1)
  }
  return scenarios
}

function pick(scenarios, names) {
  const wanted = String(names ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
  if (wanted.length === 0) return scenarios
  return wanted.map((name) => {
    const found = scenarios.find((s) => s.name === name)
    if (!found) throw new Error(`no scenario named ${name} (there are: ${scenarios.map((s) => s.name).join(', ')})`)
    return found
  })
}

function concurrencyOf(value) {
  const n = value === undefined || value === '' ? DEFAULT_CONCURRENCY : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 10) throw new Error(`concurrency must be a whole number from 1 to 10 (got "${value}")`)
  return n
}

function repeatsOf(value) {
  const n = value === undefined || value === '' ? DEFAULT_REPEATS : Number(value)
  if (!Number.isInteger(n) || n < 1 || n > MAX_REPEATS) throw new Error(`repeats must be a whole number from 1 to ${MAX_REPEATS} (got "${value}")`)
  return n
}

const recordFile = (dir, name, repeat) => join(dir, `${name}.${repeat}.json`)

/** A scenario's records, one per repeat; a run that left no file is a record with an error. */
function readRecords(dir, scenario, release, repeats) {
  return Array.from({ length: repeats }, (_, i) => {
    const file = recordFile(dir, scenario.name, i + 1)
    // A record written before repeats existed: <name>.json, the one run.
    const legacy = join(dir, `${scenario.name}.json`)
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
    if (repeats === 1 && existsSync(legacy)) return JSON.parse(readFileSync(legacy, 'utf8'))
    return missingRecord(scenario, release, `the scorer's job for this scenario left no record of run ${i + 1}`)
  })
}

function releaseOf(value) {
  if (!RELEASE.test(String(value ?? ''))) throw new Error(`"${value}" is not a qare release tag (YYYY.M.PATCH)`)
  return value
}

/** The release to score: the one named, which must be published, else qare's newest. */
async function resolveRelease(named, token) {
  if (named) {
    releaseOf(named)
    const release = await api(`repos/${QARE}/releases/tags/${named}`, { token }).catch(() => null)
    if (!release || release.draft) throw new Error(`qare has no published release ${named}`)
    return named
  }
  // The newest published release, not GitHub's latest: qare marks a release
  // latest only after a score of it clears its release gate (qare#483).
  const releases = await api(`repos/${QARE}/releases?per_page=100`, { token })
  const newest = newestPublished(releases)
  if (!newest) throw new Error('qare has no published release')
  return releaseOf(newest)
}

function output(values) {
  for (const [key, value] of Object.entries(values)) {
    console.log(`${key}=${value}`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
  }
}

function versionKey(release) {
  return release.split('.').map(Number)
}

function before(a, b) {
  const [x, y] = [versionKey(a), versionKey(b)]
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

/** The newest scores (results/<release>.json) from a release before this one. */
function previousScores(release) {
  const earlier = readdirSync(RESULTS)
    .map((f) => /^(\d+\.\d+\.\d+)\.json$/.exec(f)?.[1])
    .filter((r) => r && before(r, release) < 0)
    .sort(before)
  if (earlier.length === 0) return null
  return JSON.parse(readFileSync(join(RESULTS, `${earlier.at(-1)}.json`), 'utf8'))
}

async function pool(items, size, work) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker))
  return results
}

function logger(name) {
  return (line) => console.log(`[${name}] ${line}`)
}

async function main(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      release: { type: 'string' },
      scenarios: { type: 'string' },
      concurrency: { type: 'string' },
      repeats: { type: 'string' },
      repeat: { type: 'string' },
      'base-sha': { type: 'string' },
      event: { type: 'string' },
      out: { type: 'string' },
      'out-dir': { type: 'string' },
      records: { type: 'string' },
      trigger: { type: 'string' },
      'keep-open': { type: 'boolean', default: false },
    },
  })
  const [command, ...names] = positionals

  if (command === 'prepare') {
    const scenarios = pick(scenariosOrExit(), values.scenarios)
    const concurrency = concurrencyOf(values.concurrency)
    const repeats = repeatsOf(values.repeats)
    const release = await resolveRelease(values.release, readTokens().read)
    // The daily check scores a release once: not when a score of every
    // scenario is on main, nor while its score waits to merge. A score of
    // some scenarios (a manual run of a few) is not a score of the release,
    // which qare's release gate needs (qare#483), so the daily check scores
    // it in full. A manual run scores it again on purpose.
    let why = ''
    if (values.event !== 'workflow_dispatch') {
      const file = join(RESULTS, `${release}.json`)
      const left = existsSync(file) ? uncovered(JSON.parse(readFileSync(file, 'utf8')), scenariosOrExit().map((s) => s.name)) : null
      if (left !== null && left.length === 0) why = `qare ${release} is already scored on every scenario (results/${release}.md)`
      else {
        const owner = REPO.split('/')[0]
        const waiting = await api(`repos/${REPO}/pulls?state=open&head=${encodeURIComponent(`${owner}:score/${release}`)}`, { token: readTokens().read })
        if (waiting.length > 0) why = `the score of qare ${release} waits to merge in ${waiting[0].html_url}`
      }
    }
    output({ release, scenarios: JSON.stringify(scenarios.map((s) => s.name)), concurrency, repeats, skip: why !== '' })
    if (why) console.log(`${why}; start the workflow by hand to score it again`)
    return
  }

  if (command === 'run') {
    if (names.length !== 1) throw new Error('run takes one scenario name')
    const dir = values['out-dir']
    if (!dir) throw new Error('run needs --out-dir <dir>')
    const [scenario] = pick(scenariosOrExit(), names[0])
    const repeats = repeatsOf(values.repeats)
    const repeat = values.repeat === undefined ? 1 : Number(values.repeat)
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > repeats) throw new Error(`repeat must be a whole number from 1 to ${repeats} (got "${values.repeat}")`)
    const baseSha = values['base-sha'] || undefined
    if (baseSha !== undefined && !/^[0-9a-f]{40}$/.test(baseSha)) throw new Error(`--base-sha must be a full commit sha (got "${baseSha}")`)
    mkdirSync(dir, { recursive: true })
    // A failed run is a record with an error, scored as undecided; the job
    // still succeeds so the score is written.
    const record = await runOnce(scenario, { release: releaseOf(values.release), repo: REPO, tokens: readTokens(), baseSha, repeat, repeats, close: repeat === repeats, keepOpen: values['keep-open'], log: logger(scenario.name) })
    writeFileSync(recordFile(dir, scenario.name, repeat), `${JSON.stringify(record, null, 2)}\n`)
    return
  }

  if (command === 'base') {
    output({ sha: resolveBase() })
    return
  }

  if (command === 'all') {
    const dir = values['out-dir']
    if (!dir) throw new Error('all needs --out-dir <dir>')
    mkdirSync(dir, { recursive: true })
    const scenarios = pick(scenariosOrExit(), values.scenarios)
    const release = releaseOf(values.release)
    const tokens = readTokens()
    const repeats = repeatsOf(values.repeats)
    // At most --concurrency QARE runs at once: a scenario's runs go one after another.
    await pool(scenarios, concurrencyOf(values.concurrency), async (scenario) => {
      await runScenario(scenario, { release, repo: REPO, tokens, repeats, keepOpen: values['keep-open'], log: logger(scenario.name), onRecord: (record) => writeFileSync(recordFile(dir, scenario.name, record.repeat), `${JSON.stringify(record, null, 2)}\n`) })
    })
    return
  }

  if (command === 'render') {
    const release = releaseOf(values.release)
    if (!values.records) throw new Error('render needs --records <dir>')
    const all = scenariosOrExit()
    const ran = new Set(pick(all, values.scenarios).map((s) => s.name))
    const repeats = repeatsOf(values.repeats)
    // A run of some scenarios rescores those alone: the others keep the
    // scores an earlier run of this release gave them (results/<release>.json).
    const earlier = existsSync(join(RESULTS, `${release}.json`)) ? JSON.parse(readFileSync(join(RESULTS, `${release}.json`), 'utf8')).scenarios ?? [] : []
    const scored = all.flatMap((scenario) => {
      if (!ran.has(scenario.name)) {
        const kept = earlier.find((s) => s.scenario === scenario.name)
        return kept ? [{ ...kept, carried: true }] : []
      }
      return [scoreRuns(scenario, readRecords(values.records, scenario, release, repeats))]
    })
    const date = new Date().toISOString().slice(0, 10)
    const previous = changesSince(previousScores(release), scored)
    writeFileSync(join(RESULTS, `${release}.md`), renderPage({ release, scored, date, trigger: values.trigger, concurrency: concurrencyOf(values.concurrency), previous }))
    writeFileSync(join(RESULTS, `${release}.json`), renderData({ release, scored, date }))
    const readme = join(RESULTS, 'README.md')
    writeFileSync(readme, updateTable(readFileSync(readme, 'utf8'), release, tableRow(release, scored)))
    console.log(`wrote results/${release}.md, results/${release}.json and its row in results/README.md`)
    return
  }

  if (command === 'publish') {
    await publish(releaseOf(values.release), readTokens())
    return
  }

  throw new Error('usage: cli.js prepare | run <name> | all | render | publish (see the head of this file)')
}

/**
 * Land the score on main through a pull request: commit results/ on
 * score/<release>, open the pull request, wait for CI and the disclosure
 * guard, and squash-merge it at the head they passed on.
 */
async function publish(release, tokens) {
  const branch = `score/${release}`
  git(['checkout', '--quiet', '-B', branch])
  git(['add', 'results'])
  if (git(['status', '--porcelain', '--', 'results']) === '') {
    console.log('nothing to publish: results/ is unchanged')
    return
  }
  git(['commit', '--quiet', '-m', `Score qare ${release} against the scenarios\n\nWritten by scripts/score from the Score workflow's runs.`])
  const sha = git(['rev-parse', 'HEAD'])
  git(['push', '--quiet', '--force', `https://x-access-token:${tokens.write}@github.com/${REPO}.git`, `${sha}:refs/heads/${branch}`])
  const owner = REPO.split('/')[0]
  const open = await api(`repos/${REPO}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`, { token: tokens.read })
  const body = `The score of qare ${release} against every scenario: [results/${release}.md](../blob/${branch}/results/${release}.md), written by scripts/score${process.env.GITHUB_RUN_ID ? ` in the Score workflow ([run](https://github.com/${REPO}/actions/runs/${process.env.GITHUB_RUN_ID}))` : ''}.\n\nA wrong answer blocks no qare release yet; it is reported here.`
  const pr = open.length > 0 ? open[0] : await api(`repos/${REPO}/pulls`, { method: 'POST', token: tokens.write, body: { title: `Score qare ${release} against the scenarios`, body, head: branch, base: 'main' } })
  console.log(`pull request ${pr.html_url}`)
  // CI and the disclosure guard must pass at this head. An empty list is
  // "not started yet", never "all passed".
  const deadline = Date.now() + 40 * 60_000
  for (;;) {
    const runs = (await api(`repos/${REPO}/actions/runs?head_sha=${sha}&event=pull_request&per_page=50`, { token: tokens.read }))?.workflow_runs ?? []
    const wanted = ['.github/workflows/ci.yml', '.github/workflows/disclosure-guard.yml'].map((path) => runs.filter((r) => r.path === path).sort((a, b) => b.id - a.id)[0])
    if (wanted.every((r) => r?.status === 'completed')) {
      const failed = wanted.filter((r) => r.conclusion !== 'success')
      if (failed.length > 0) throw new Error(`the score's pull request did not pass: ${failed.map((r) => `${r.name} ${r.conclusion} (${r.html_url})`).join(', ')}; it stays open`)
      break
    }
    if (Date.now() > deadline) throw new Error("CI and the disclosure guard did not finish on the score's pull request within 40 min; it stays open")
    await sleep(20_000)
  }
  await api(`repos/${REPO}/pulls/${pr.number}/merge`, { method: 'PUT', token: tokens.write, body: { merge_method: 'squash', sha } })
  await api(`repos/${REPO}/git/refs/heads/${encodeURIComponent(branch)}`, { method: 'DELETE', token: tokens.write }).catch(() => {})
  console.log(`merged ${pr.html_url}`)
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exit(1)
})
