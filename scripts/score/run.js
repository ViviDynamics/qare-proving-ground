// Run one scenario through the real pipeline on one qare release, as many
// times as asked: recreate its branch from main with QARE pinned to the
// release, open or refresh its issue and its pull request, wait for the QARE
// run, and gather what the run left (the judged result, the plan, the
// comment's hosts, any stub issue) into a record that compare.js scores.
// Each repeat pushes the same tree again as a new commit (its message names
// the repeat), so the open pull request starts a fresh QARE run of its own,
// one after another. The pull request and the issue are closed after the last
// run: scenario branches carry planted bugs and are never merged.
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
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

function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/** What a completed run left: its judged result, its plan, its usage and its comment's hosts. */
export async function collect(run, scenario, record, { repo, tokens }) {
  const artifacts = (await api(`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`, { token: tokens.read }))?.artifacts ?? []
  const names = new Set(artifacts.filter((a) => !a.expired).map((a) => a.name))
  const dir = mkdtempSync(join(tmpdir(), `score-${scenario.name}-`))
  try {
    for (const name of ['judge-artifacts', 'plan.json']) {
      if (names.has(name)) await gh(['run', 'download', String(run.id), '-R', repo, '-n', name, '-D', join(dir, name)], { token: tokens.read })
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
  // Stub issues the run filed or touched: titled for a host, updated since the run began.
  const since = encodeURIComponent(run.run_started_at)
  const issues = await list(`repos/${repo}/issues?state=all&since=${since}&per_page=100`, { token: tokens.read })
  record.stubIssues = issues.filter((i) => !i.pull_request && /stub/i.test(i.title)).map((i) => ({ number: i.number, title: i.title, url: i.html_url }))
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
    error: null,
  }
}

/**
 * Run one scenario on one release `repeats` times and return a record per
 * run, handing each to onRecord as soon as it is gathered so a job cut short
 * keeps the runs it finished. Never throws: a failure is that run's error,
 * and the criteria it left unanswered score as undecided. Every run starts
 * from the same base commit.
 */
export async function runScenario(scenario, options) {
  const { release, repo, tokens, base = 'origin/main', keepOpen = false, repeats = 1, onRecord = () => {}, log = () => {} } = options
  const timing = { appearMs: 10 * 60_000, completeMs: 120 * 60_000, pollMs: 20_000, ...options.timing }
  const records = []
  let baseSha = null
  let issue = null
  let pullRequest = null
  try {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      const record = emptyRecord(scenario, release, repeat, repeats)
      const say = repeats > 1 ? (line) => log(`run ${repeat} of ${repeats}: ${line}`) : log
      try {
        if (baseSha === null) {
          if (base === 'origin/main') git(['fetch', '--quiet', 'origin', 'main'], { cwd: ROOT })
          baseSha = git(['rev-parse', '--verify', `${base}^{commit}`])
        }
        record.base = { ref: base, sha: baseSha }
        if (issue === null) {
          issue = await ensureIssue(scenario, { repo, tokens })
          say(`issue ${issue.url}`)
        }
        record.issue = issue
        const push = `https://x-access-token:${tokens.write}@github.com/${repo}.git`
        // The repeat's trailer makes each run's commit its own, even when two
        // are made within the same second.
        const trailers = repeats > 1 ? [`Score-Run: ${repeat} of ${repeats}`] : []
        const { sha } = recreateBranch(scenario, { base, baseSha, pin: release, push, trailers })
        record.branch = { name: scenario.branch, sha }
        say(`${scenario.branch} at ${sha.slice(0, 12)}, QARE pinned to ${release}`)
        pullRequest = await ensurePullRequest(scenario, issue, { repo, tokens })
        record.pullRequest = pullRequest
        say(`pull request ${pullRequest.url}${pullRequest.refreshed ? ' (refreshed)' : ''}`)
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
      }
      records.push(record)
      onRecord(record)
    }
  } finally {
    if (!keepOpen) {
      // Best effort: a scenario's pull request is closed unmerged after its last run.
      if (pullRequest) await api(`repos/${repo}/pulls/${pullRequest.number}`, { method: 'PATCH', token: tokens.write, body: { state: 'closed' } }).catch((e) => log(`could not close the pull request: ${e.message}`))
      if (issue) await api(`repos/${repo}/issues/${issue.number}`, { method: 'PATCH', token: tokens.write, body: { state: 'closed', state_reason: 'not_planned' } }).catch((e) => log(`could not close the issue: ${e.message}`))
    }
  }
  return records
}
