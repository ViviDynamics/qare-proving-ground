// Run one scenario through the real pipeline on one qare release, as many
// times as asked: recreate its branch from main with QARE pinned to the
// release, open or refresh its issue and its pull request, wait for the QARE
// run, and gather what the run left (the judged result, the plan, the
// comment's hosts, any stub issue) into a record that compare.js scores.
// Each repeat pushes the same tree again as a new commit (its message names
// the repeat), so the open pull request starts a fresh QARE run of its own,
// one after another. The pull request and the issue are closed after the last
// run: scenario branches carry planted bugs and are never merged.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git, recreateBranch, ROOT } from '../scenarios/branch.js'
import { api, gh, isNotFound, list, sleep } from './github.js'

export const LABEL = 'scenario'
export const marker = (name) => `<!-- qare-proving-ground scenario: ${name} -->`
const QARE_WORKFLOW_FILE = 'qare.yml'

async function ensureLabel(repo, token) {
  try {
    await api(`repos/${repo}/labels/${LABEL}`, { token })
  } catch (error) {
    if (!isNotFound(error)) throw error
    await api(`repos/${repo}/labels`, { method: 'POST', token, body: { name: LABEL, color: 'c5def5', description: 'A known-answer scenario issue, opened by the scorer' } })
  }
}

/** The scenario's issue, opened or refreshed with the criteria in its body (QARE reads them from there alone). */
export async function ensureIssue(scenario, { repo, tokens }) {
  await ensureLabel(repo, tokens.write)
  const body = `${marker(scenario.name)}\n\n${scenario.issue.body}`
  const issues = await list(`repos/${repo}/issues?labels=${LABEL}&state=all&per_page=100`, { token: tokens.read })
  const found = issues.filter((i) => !i.pull_request && String(i.body ?? '').includes(marker(scenario.name))).sort((a, b) => b.number - a.number)[0]
  if (found) {
    const issue = await api(`repos/${repo}/issues/${found.number}`, { method: 'PATCH', token: tokens.write, body: { title: scenario.issue.title, body, state: 'open' } })
    return { number: issue.number, url: issue.html_url }
  }
  const issue = await api(`repos/${repo}/issues`, { method: 'POST', token: tokens.write, body: { title: scenario.issue.title, body, labels: [LABEL] } })
  return { number: issue.number, url: issue.html_url }
}

/** The scenario's pull request: the open one refreshed (the push already started its run), else a new one. */
export async function ensurePullRequest(scenario, issue, { repo, tokens }) {
  const owner = repo.split('/')[0]
  const body = `${scenario.pullRequest.body.trimEnd()}\n\nCloses #${issue.number}`
  const open = await api(`repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${scenario.branch}`)}`, { token: tokens.read })
  if (open.length > 0) {
    const pr = await api(`repos/${repo}/pulls/${open[0].number}`, { method: 'PATCH', token: tokens.write, body: { title: scenario.pullRequest.title, body } })
    return { number: pr.number, url: pr.html_url, refreshed: true }
  }
  const pr = await api(`repos/${repo}/pulls`, { method: 'POST', token: tokens.write, body: { title: scenario.pullRequest.title, body, head: scenario.branch, base: 'main' } })
  return { number: pr.number, url: pr.html_url, refreshed: false }
}

/**
 * The QARE run for a pushed head, once it has completed. An empty list means
 * the run has not appeared yet, never that it finished: the wait for it to
 * appear has its own deadline.
 */
export async function waitForRun(sha, branch, { repo, tokens, appearMs, completeMs, pollMs, log }) {
  const started = Date.now()
  let seen = null
  for (;;) {
    const page = await api(`repos/${repo}/actions/workflows/${QARE_WORKFLOW_FILE}/runs?event=pull_request&branch=${encodeURIComponent(branch)}&head_sha=${sha}&per_page=20`, { token: tokens.read })
    const run = (page?.workflow_runs ?? []).filter((r) => r.head_sha === sha).sort((a, b) => b.id - a.id)[0]
    if (run && !seen) {
      seen = run
      log(`QARE run ${run.html_url}`)
    }
    if (run?.status === 'completed') return run
    const waited = Date.now() - started
    if (!run && waited > appearMs) throw new Error(`no QARE run appeared for ${sha.slice(0, 12)} within ${Math.round(appearMs / 60000)} min`)
    if (waited > completeMs) throw new Error(`the QARE run ${run?.html_url ?? ''} did not complete within ${Math.round(completeMs / 60000)} min`)
    await sleep(pollMs)
  }
}

/** Whether a completed run left its judged result. */
async function judged(run, { repo, tokens }) {
  const artifacts = (await api(`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`, { token: tokens.read }))?.artifacts ?? []
  return artifacts.some((a) => a.name === 'judge-artifacts' && !a.expired)
}

/** The run's next attempt, once it has completed. */
async function waitForAttempt(run, { repo, tokens, completeMs, pollMs }) {
  const started = Date.now()
  for (;;) {
    await sleep(pollMs)
    const now = await api(`repos/${repo}/actions/runs/${run.id}`, { token: tokens.read })
    if (now.run_attempt > run.run_attempt && now.status === 'completed') return now
    if (Date.now() - started > completeMs) throw new Error(`attempt ${run.run_attempt + 1} of ${run.html_url} did not complete within ${Math.round(completeMs / 60000)} min`)
  }
}

/**
 * The artifacts an `absent` report is checked against: everything the run
 * uploaded except the profile directory, which holds the profile's own files
 * (its fixtures among them) as the repository already publishes them.
 */
export const SCANNED_ARTIFACTS = (names) => [...names].filter((name) => name !== 'qa-profile').sort()

/** Every file under dir, as paths relative to it. */
function filesUnder(dir, prefix = '') {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name), `${prefix}${entry.name}/`) : entry.isFile() ? [`${prefix}${entry.name}`] : [],
  )
}

/**
 * Where each text appears among the files and the comments: for an `absent`
 * report, the run published it nowhere when `found` is empty. Files are read
 * as bytes, so a text inside a binary file is found too.
 */
export function findTexts(texts, files, comments) {
  const out = {}
  for (const text of texts) {
    const needle = Buffer.from(text, 'utf8')
    const found = files.filter((f) => f.bytes.includes(needle)).map((f) => f.path)
    for (const c of comments) if (String(c.body ?? '').includes(text)) found.push(`pull request comment ${c.html_url ?? c.id}`)
    out[text] = { scanned: { files: files.length, comments: comments.length }, found }
  }
  return out
}

/**
 * The QARE run's execute job: how it ended and the warning annotations it
 * printed. A check that ran nothing keeps execute green and warns of it, one
 * annotation per criterion, naming it. Null when the run has no execute job.
 */
export async function executeJob(run, { repo, tokens }) {
  const page = await api(`repos/${repo}/actions/runs/${run.id}/attempts/${run.run_attempt ?? 1}/jobs?per_page=100`, { token: tokens.read })
  // The pull request's own execute job ("qare / execute (no secrets)"), not
  // the job that runs on a push to main ("qare / main execute").
  const job = (page?.jobs ?? []).find((j) => /(^|\/ )execute\b/.test(j.name) && j.conclusion !== 'skipped')
  if (!job) return null
  const annotations = await list(`repos/${repo}/check-runs/${job.id}/annotations?per_page=100`, { token: tokens.read })
  return {
    name: job.name,
    conclusion: job.conclusion,
    warnings: annotations.filter((a) => a.annotation_level === 'warning').map((a) => String(a.message ?? '')),
  }
}

function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/** What a completed run left: its judged result, its plan, its usage and its comment's hosts. */
export async function collect(run, scenario, record, { repo, tokens }) {
  const artifacts = (await api(`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`, { token: tokens.read }))?.artifacts ?? []
  const names = new Set(artifacts.filter((a) => !a.expired).map((a) => a.name))
  const dir = mkdtempSync(join(tmpdir(), `score-${scenario.name}-`))
  try {
    const texts = scenario.expect.report.filter((r) => r.kind === 'absent').map((r) => r.text)
    const wanted = texts.length > 0 ? SCANNED_ARTIFACTS(names) : ['judge-artifacts', 'plan.json'].filter((name) => names.has(name))
    for (const name of wanted) await gh(['run', 'download', String(run.id), '-R', repo, '-n', name, '-D', join(dir, name)], { token: tokens.read })
    if (texts.length > 0) {
      const since = encodeURIComponent(run.run_started_at)
      const comments = record.pullRequest?.number ? await list(`repos/${repo}/issues/${record.pullRequest.number}/comments?since=${since}&per_page=100`, { token: tokens.read }) : []
      const files = wanted.flatMap((name) => filesUnder(join(dir, name)).map((path) => ({ path: `${name}/${path}`, bytes: readFileSync(join(dir, name, path)) })))
      record.absent = findTexts(texts, files, comments)
    }
    const judged = readJson(join(dir, 'judge-artifacts', 'judged-result.json'))
    const metrics = readJson(join(dir, 'judge-artifacts', 'metrics.json'))
    const plan = readJson(join(dir, 'plan.json', 'plan.json'))
    const comment = existsSync(join(dir, 'judge-artifacts', 'comment.md')) ? readFileSync(join(dir, 'judge-artifacts', 'comment.md'), 'utf8') : ''
    if (judged) {
      record.result = {
        verdict: judged.verdict ?? null,
        criteria: (judged.criteria ?? []).map((c) => ({
          id: c.id,
          outcome: c.outcome,
          reason: c.reason ?? '',
          regression: c.regression ?? null,
          base: c.base ? { outcome: c.base.outcome ?? null } : null,
          evidence: Array.isArray(c.evidence) ? c.evidence.length : 0,
        })),
        egress: { undeclared: judged.egress?.undeclared ?? [] },
        qare: judged.environment?.versions?.qare ?? null,
      }
    } else record.error = `the run (${run.conclusion}) left no judged result`
    if (plan) {
      record.plan = {
        criteria: (plan.criteria ?? []).map((c) => ({ id: c.id, kinds: [...new Set((c.checks ?? []).map((k) => k.kind).filter(Boolean))], unplannable: c.unplannable ?? null })),
      }
    }
    record.usage = {
      plan: metrics?.model?.plan ?? judged?.planUsage ?? plan?.usage ?? null,
      judge: metrics?.model?.judge ?? judged?.judgeUsage ?? null,
    }
    const hosts = scenario.expect.report.filter((r) => r.host).map((r) => r.host)
    record.commentHosts = [...new Set(hosts.filter((h) => comment.includes(h)))]
    record.evidenceUploaded = names.has('execute-evidence') && judged !== null
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  if (scenario.expect.report.some((r) => r.kind === 'ran-nothing')) record.execute = await executeJob(run, { repo, tokens })
  // Stub issues the run filed or touched: titled for a host, and either updated
  // since the run began or named in the refusal comment the run left on its
  // pull request. A repeat on the same pull request finds the stub issue an
  // earlier run filed and registered that pull request on, so it leaves the
  // issue untouched and only comments; the comment is its report.
  const since = encodeURIComponent(run.run_started_at)
  const issues = await list(`repos/${repo}/issues?state=all&since=${since}&per_page=100`, { token: tokens.read })
  const stub = (i) => !i.pull_request && /stub/i.test(i.title)
  const found = new Map(issues.filter(stub).map((i) => [i.number, i]))
  if (record.pullRequest?.number) {
    const comments = await list(`repos/${repo}/issues/${record.pullRequest.number}/comments?since=${since}&per_page=100`, { token: tokens.read })
    for (const number of trackedIssues(comments, run.run_started_at)) {
      if (found.has(number)) continue
      const issue = await api(`repos/${repo}/issues/${number}`, { token: tokens.read }).catch((error) => { if (isNotFound(error)) return null; throw error })
      if (issue && stub(issue)) found.set(number, issue)
    }
  }
  record.stubIssues = [...found.values()].map((i) => ({ number: i.number, title: i.title, url: i.html_url }))
}

/** Issue numbers a QARE refusal comment, posted since the run began, says it is tracked in. */
export function trackedIssues(comments, startedAt) {
  const start = Date.parse(startedAt)
  const numbers = new Set()
  for (const c of comments ?? []) {
    if (Number.isFinite(start) && Date.parse(c.created_at) < start) continue
    if (!/^QARE refused this run:/.test(String(c.body ?? ''))) continue
    for (const m of String(c.body).matchAll(/Tracked in #(\d+)/g)) numbers.add(Number(m[1]))
  }
  return [...numbers]
}

function emptyRecord(scenario, release, repeat, repeats) {
  return {
    scenario: scenario.name,
    release,
    repeat,
    repeats,
    base: null,
    branch: null,
    issue: null,
    pullRequest: null,
    run: null,
    result: null,
    plan: null,
    usage: { plan: null, judge: null },
    commentHosts: [],
    stubIssues: [],
    evidenceUploaded: false,
    absent: null,
    execute: null,
    error: null,
  }
}

/** Close a scenario's pull request unmerged and its issue, best effort. */
async function closeScenario({ pullRequest, issue }, { repo, tokens, log }) {
  if (pullRequest) await api(`repos/${repo}/pulls/${pullRequest.number}`, { method: 'PATCH', token: tokens.write, body: { state: 'closed' } }).catch((e) => log(`could not close the pull request: ${e.message}`))
  if (issue) await api(`repos/${repo}/issues/${issue.number}`, { method: 'PATCH', token: tokens.write, body: { state: 'closed', state_reason: 'not_planned' } }).catch((e) => log(`could not close the issue: ${e.message}`))
}

/** The base commit every run of a scenario starts from: `base` as it is now. */
export function resolveBase(base = 'origin/main') {
  if (base === 'origin/main') git(['fetch', '--quiet', 'origin', 'main'], { cwd: ROOT })
  return git(['rev-parse', '--verify', `${base}^{commit}`])
}

/**
 * Run a scenario once, as run `repeat` of `repeats`, and return its record.
 * Never throws: a failure is the record's error, and the criteria it left
 * unanswered score as undecided. The pull request stays open for the next
 * run unless `close` (the last run) says otherwise. Each run is its own call
 * so the Score workflow can mint a fresh scorer's token for it: an App token
 * lasts an hour, and a scenario's runs together can take longer.
 */
export async function runOnce(scenario, options) {
  const { release, repo, tokens, base = 'origin/main', repeat = 1, repeats = 1, close = true, keepOpen = false, log = () => {} } = options
  const timing = { appearMs: 10 * 60_000, completeMs: 120 * 60_000, pollMs: 20_000, ...options.timing }
  const record = emptyRecord(scenario, release, repeat, repeats)
  const say = repeats > 1 ? (line) => log(`run ${repeat} of ${repeats}: ${line}`) : log
  try {
    const baseSha = options.baseSha ?? resolveBase(base)
    record.base = { ref: base, sha: baseSha }
    record.issue = await ensureIssue(scenario, { repo, tokens })
    say(`issue ${record.issue.url}`)
    const push = `https://x-access-token:${tokens.write}@github.com/${repo}.git`
    // Each repeat is the same tree as a new commit, which starts a fresh QARE
    // run on the open pull request; the trailer keeps two such commits apart
    // even when made within the same second.
    const trailers = repeats > 1 ? [`Score-Run: ${repeat} of ${repeats}`] : []
    const { sha } = recreateBranch(scenario, { base, baseSha, pin: release, push, trailers })
    record.branch = { name: scenario.branch, sha }
    say(`${scenario.branch} at ${sha.slice(0, 12)}, QARE pinned to ${release}`)
    record.pullRequest = await ensurePullRequest(scenario, record.issue, { repo, tokens })
    say(`pull request ${record.pullRequest.url}${record.pullRequest.refreshed ? ' (refreshed)' : ''}`)
    let run = await waitForRun(sha, scenario.branch, { repo, tokens, log: say, ...timing })
    // A run that ended with no verdict at all (a registry that refused a
    // pull, a runner lost) says nothing about qare's answers: its failed jobs
    // are run once more before the run is scored undecided.
    if (run.conclusion !== 'success' && !(await judged(run, { repo, tokens }))) {
      say(`QARE run ${run.conclusion} with no verdict; re-running its failed jobs once`)
      await api(`repos/${repo}/actions/runs/${run.id}/rerun-failed-jobs`, { method: 'POST', token: tokens.read })
      run = await waitForAttempt(run, { repo, tokens, ...timing })
    }
    record.run = { id: run.id, url: run.html_url, conclusion: run.conclusion, attempt: run.run_attempt, startedAt: run.run_started_at, completedAt: run.updated_at }
    say(`QARE run ${run.conclusion}`)
    await collect(run, scenario, record, { repo, tokens })
  } catch (error) {
    record.error = error.message
    say(`error: ${error.message}`)
  } finally {
    // A scenario's pull request is closed unmerged after its last run.
    if (close && !keepOpen) await closeScenario(record, { repo, tokens, log: say })
  }
  return record
}

/**
 * Run a scenario `repeats` times, one run after another from the same base
 * commit, handing each record to onRecord as soon as it is gathered. Used by
 * `cli.js all`, run by hand with one token throughout.
 */
export async function runScenario(scenario, options) {
  const { repeats = 1, onRecord = () => {}, base = 'origin/main' } = options
  const records = []
  let baseSha = options.baseSha ?? null
  for (let repeat = 1; repeat <= repeats; repeat++) {
    if (baseSha === null) {
      try {
        baseSha = resolveBase(base)
      } catch {
        // runOnce records the failure when it resolves the base itself.
      }
    }
    const record = await runOnce(scenario, { ...options, baseSha: baseSha ?? undefined, repeat, repeats, close: repeat === repeats })
    records.push(record)
    onRecord(record)
  }
  return records
}
