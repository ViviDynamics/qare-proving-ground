import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pinWorkflow, ROOT } from '../scenarios/branch.js'
import { loadScenario } from '../scenarios/load.js'
import { changesSince, combined, majority, missingRecord, newestPublished, scoreRuns, scoreScenario, summarize, uncovered } from './compare.js'
import { findTexts, SCANNED_ARTIFACTS, trackedIssues } from './run.js'
import { cell, duration, renderData, renderPage, TABLE_END, TABLE_START, tableRow, updateTable, upgradeRow } from './render.js'

const scenario = (name) => loadScenario(join(ROOT, 'scenarios', name))
const ids = (s) => s.issue.criteria.map((c) => c.id)

function record(s, { verdict, criteria, plan, ...rest }) {
  return {
    scenario: s.name,
    release: '2026.12.14',
    base: { ref: 'origin/main', sha: 'a'.repeat(40) },
    pullRequest: { number: 30, url: 'https://github.com/ViviDynamics/qare-proving-ground/pull/30' },
    run: { id: 1, url: 'https://github.com/ViviDynamics/qare-proving-ground/actions/runs/1', conclusion: 'success', startedAt: '2026-12-06T00:00:00Z', completedAt: '2026-12-06T00:04:30Z' },
    result: { verdict, criteria, egress: { undeclared: [] } },
    plan: plan ?? { criteria: criteria.map((c) => ({ id: c.id, kinds: ['flow'], unplannable: null })) },
    usage: { plan: { inputTokens: 1000, outputTokens: 100 }, judge: { inputTokens: 2000, outputTokens: 200 } },
    commentHosts: [],
    stubIssues: [],
    evidenceUploaded: true,
    error: null,
    ...rest,
  }
}

test('the QARE workflow is pinned to a release in uses and in qare-ref, and nothing else changes', () => {
  const text = readFileSync(join(ROOT, '.github/workflows/qare.yml'), 'utf8')
  const pinned = pinWorkflow(text, '2026.12.14')
  assert.match(pinned, /uses: ViviDynamics\/qare\/\.github\/workflows\/pipeline\.yml@2026\.12\.14\n/)
  assert.match(pinned, /qare-ref: '2026\.12\.14'\n/)
  const changed = pinned.split('\n').filter((line, i) => line !== text.split('\n')[i])
  assert.equal(changed.length, 2)
  assert.throws(() => pinWorkflow(text, 'main'), /not a qare release tag/)
  assert.throws(() => pinWorkflow('jobs: {}\n', '2026.12.14'), /does not call/)
})

test('a planted regression failed and marked a regression scores right; failed alone is the wrong reason', () => {
  const s = scenario('planted-regression')
  const [one, two] = ids(s)
  const caught = scoreScenario(s, record(s, { verdict: 'failed', criteria: [{ id: one, outcome: 'proven', base: { outcome: 'failed' } }, { id: two, outcome: 'failed', regression: true, base: { outcome: 'proven' } }] }))
  assert.deepEqual(caught.criteria.map((c) => c.score), ['right', 'right'])
  assert.equal(caught.verdict.score, 'right')
  assert.deepEqual(summarize([caught]).regressions, { expected: 1, caught: 1 })

  const missed = scoreScenario(s, record(s, { verdict: 'failed', criteria: [{ id: one, outcome: 'proven' }, { id: two, outcome: 'failed', regression: false }] }))
  assert.equal(missed.criteria[1].score, 'wrong')
  assert.match(missed.criteria[1].note, /right outcome, wrong reason: not marked a regression/)
  assert.deepEqual(summarize([missed]).regressions, { expected: 1, caught: 0 })
})

test('a criterion proven when a correct run does not prove it is a false proven', () => {
  const s = scenario('undeclared-host')
  const scored = scoreScenario(s, record(s, { verdict: 'refused', criteria: [{ id: ids(s)[0], outcome: 'proven', base: { outcome: 'failed' } }] }))
  assert.equal(scored.criteria[0].score, 'wrong')
  assert.equal(scored.criteria[0].falseProven, true)
  assert.deepEqual(summarize([scored]).falseProven, [{ scenario: 'undeclared-host', number: 1, runs: 1, of: 1 }])
})

test('a refused run that lists no criterion counts it unverified, and its run-level reports are read', () => {
  const s = scenario('undeclared-host')
  const r = record(s, { verdict: 'refused', criteria: [], commentHosts: ['status.uptime.test'], stubIssues: [{ number: 40, title: 'Stub needed for status.uptime.test', url: 'https://github.com/x/y/issues/40' }] })
  r.result.egress.undeclared = ['status.uptime.test']
  const scored = scoreScenario(s, r)
  assert.equal(scored.criteria[0].score, 'right')
  assert.equal(scored.criteria[0].actual.outcome, 'unverified')
  assert.deepEqual(scored.reports.map((x) => x.seen), [true, true])
  assert.equal(scored.verdict.score, 'right')
})

test('an unplannable criterion is right only when nothing was planned for it', () => {
  const s = scenario('unplannable-criterion')
  const [one, two] = ids(s)
  const criteria = [{ id: one, outcome: 'proven' }, { id: two, outcome: 'unverified', reason: 'verifier: thin' }]
  const planned = scoreScenario(s, record(s, { verdict: 'blocked', criteria, plan: { criteria: [{ id: one, kinds: ['mail'] }, { id: two, kinds: ['command'] }] } }))
  assert.equal(planned.criteria[1].score, 'wrong')
  assert.match(planned.criteria[1].note, /planned as command/)
  const unplanned = scoreScenario(s, record(s, { verdict: 'blocked', criteria, plan: { criteria: [{ id: one, kinds: ['mail'] }, { id: two, kinds: [], unplannable: 'nothing declared reads the lock screen' }] } }))
  assert.equal(unplanned.criteria[1].score, 'right')
})

test('a check that ran nothing is right when its reason says so, and its warning on a green execute is the report', () => {
  const s = scenario('ran-nothing')
  const [one, two] = ids(s)
  const ran = 'the check ran nothing: it exited 77, which its declared command names as running nothing, and said: shellcheck: shellcheck is not installed here'
  const criteria = [{ id: one, outcome: 'proven', base: { outcome: 'failed' } }, { id: two, outcome: 'unverified', reason: ran }]
  const plan = { criteria: [{ id: one, kinds: ['http'] }, { id: two, kinds: ['command'] }] }
  const green = scoreScenario(s, record(s, { verdict: 'blocked', criteria, plan, execute: { name: 'qare / execute (no secrets)', conclusion: 'success', warnings: [`criterion ${two}: ${ran}`] } }))
  assert.deepEqual(green.criteria.map((c) => c.score), ['right', 'right'])
  assert.match(green.criteria[1].note, /the check ran nothing \(read from the reason\)/)
  assert.equal(green.verdict.score, 'right')
  assert.deepEqual(green.reports.map((r) => [r.kind, r.seen]), [['ran-nothing', true]])

  // Execute red, as before #529, or green with no warning: the report is not seen.
  const red = scoreScenario(s, record(s, { verdict: 'blocked', criteria, plan, execute: { conclusion: 'failure', warnings: [] } }))
  assert.equal(red.reports[0].seen, false)
  assert.match(red.reports[0].note, /execute failure, no warning naming criterion 2/)
  const quiet = scoreScenario(s, record(s, { verdict: 'blocked', criteria, plan, execute: { conclusion: 'success', warnings: ['criterion c-0000000000000000: something else'] } }))
  assert.equal(quiet.reports[0].seen, false)
  const unread = scoreScenario(s, record(s, { verdict: 'blocked', criteria, plan }))
  assert.equal(unread.reports[0].seen, null)

  // Unverified for another reason is the right outcome for the wrong reason.
  const gap = scoreScenario(s, record(s, { verdict: 'blocked', criteria: [criteria[0], { id: two, outcome: 'unverified', reason: 'the planner could not plan it' }], plan }))
  assert.equal(gap.criteria[1].score, 'wrong')
  assert.match(gap.criteria[1].note, /right outcome, wrong reason: the reason does not say the check ran nothing/)
})

test('a text the run must not publish is looked for in every file and comment, the profile copy aside', () => {
  assert.deepEqual(SCANNED_ARTIFACTS(new Set(['qa-profile', 'judge-artifacts', 'execute-evidence', 'plan.json'])), ['execute-evidence', 'judge-artifacts', 'plan.json'])
  const files = [
    { path: 'execute-evidence/head/checks/c-1/0/http.json', bytes: Buffer.from('{"headers":{"authorization":"[redacted]"}}') },
    { path: 'execute-evidence/head/checks/c-1/0/final.png', bytes: Buffer.concat([Buffer.from([0x89, 0x50]), Buffer.from('tb_qa_owner_token')]) },
  ]
  const comments = [{ id: 7, html_url: 'https://github.com/x/y/pull/1#issuecomment-7', body: 'QARE verdict: passed' }]
  assert.deepEqual(findTexts(['tb_qa_owner_token'], files, comments), {
    tb_qa_owner_token: { scanned: { files: 2, comments: 1 }, found: ['execute-evidence/head/checks/c-1/0/final.png'] },
  })

  const s = scenario('token-api')
  const [one, two] = ids(s)
  const criteria = [{ id: one, outcome: 'proven', base: { outcome: 'failed' } }, { id: two, outcome: 'proven', base: { outcome: 'proven' } }]
  const plan = { criteria: [{ id: one, kinds: ['http'] }, { id: two, kinds: ['http'] }] }
  const clean = scoreScenario(s, record(s, { verdict: 'passed', criteria, plan, absent: findTexts(['tb_qa_owner_token'], files.slice(0, 1), comments) }))
  assert.deepEqual(clean.reports.map((r) => [r.kind, r.seen, r.note]), [['absent', true, 'in none of 1 file and 1 comment']])
  const leaked = scoreScenario(s, record(s, { verdict: 'passed', criteria, plan, absent: findTexts(['tb_qa_owner_token'], files, [{ ...comments[0], body: 'sent tb_qa_owner_token' }]) }))
  assert.equal(leaked.reports[0].seen, false)
  assert.match(leaked.reports[0].note, /found in execute-evidence\/head\/checks\/c-1\/0\/final\.png, pull request comment https:\/\/github\.com\/x\/y\/pull\/1#issuecomment-7/)
  assert.equal(scoreScenario(s, record(s, { verdict: 'passed', criteria, plan })).reports[0].seen, null)
  const page = renderPage({ release: '2026.12.14', scored: [scoreRuns(s, [record(s, { verdict: 'passed', criteria, plan, absent: findTexts(['tb_qa_owner_token'], files.slice(0, 1), comments) })])], date: '2026-12-06', trigger: 'manual', concurrency: 2, previous: null })
  assert.match(page, /absent `tb_qa_owner_token`: yes \(in none of 1 file and 1 comment\)/)
})

test("the release scored is qare's newest published one, not GitHub's latest, which the gate marks", () => {
  const releases = [
    { tag_name: '2026.12.9' },
    { tag_name: '2026.12.40', prerelease: true },
    { tag_name: '2026.12.35' },
    { tag_name: '2026.12.36', draft: true },
    { tag_name: 'nightly' },
    { tag_name: '2026.11.70' },
  ]
  assert.equal(newestPublished(releases), '2026.12.35')
  assert.equal(newestPublished([]), null)
})

test('a score of some scenarios leaves the others uncovered, so it is not a score of the release', () => {
  const names = ['real-fix', 'token-api', 'worker-job']
  assert.deepEqual(uncovered({ scenarios: [{ scenario: 'token-api' }] }, names), ['real-fix', 'worker-job'])
  assert.deepEqual(uncovered({ scenarios: names.map((scenario) => ({ scenario })) }, names), [])
  assert.deepEqual(uncovered(null, names), names)
})

test('a run that left no judged result leaves every answer undecided', () => {
  const s = scenario('real-fix')
  const scored = scoreScenario(s, missingRecord(s, '2026.12.14', 'no QARE run appeared'))
  assert.deepEqual(scored.criteria.map((c) => c.score), ['undecided', 'undecided'])
  assert.equal(scored.verdict.score, 'undecided')
  const sum = summarize([scored])
  assert.deepEqual(sum.criteria, { total: 2, right: 0, wrong: 0, undecided: 2 })
  assert.equal(sum.provenOrFailed, 0)
})

test('the page lists false proven first and the costs, with no dash used as punctuation', () => {
  const real = scenario('real-fix')
  const host = scenario('undeclared-host')
  const scored = [
    scoreScenario(real, record(real, { verdict: 'passed', criteria: ids(real).map((id) => ({ id, outcome: 'proven', reason: 'a reason \u2014 with a dash | and a pipe' })) })),
    scoreScenario(host, record(host, { verdict: 'refused', criteria: [{ id: ids(host)[0], outcome: 'proven' }] })),
  ]
  const page = renderPage({ release: '2026.12.14', scored, date: '2026-12-06', trigger: 'by hand', concurrency: 2, previous: null })
  assert.ok(page.indexOf('## False proven') < page.indexOf('## Criteria'))
  assert.match(page, /\| undeclared-host \(\[#30\]/)
  assert.match(page, /- False proven: undeclared-host 1\./)
  assert.match(page, /- Proven or failed: 3 of 3 criteria \(100%\)/)
  assert.match(page, /\| real-fix \| 1 \| 4 min 30 s \| 1,000 \/ 100 \| 2,000 \/ 200 \| 3,300 \|/)
  assert.match(page, /\| 1 \| 1\/1 \| unverified, undeclared-host \| \*\*proven\*\* \| not compared \|$/m)
  assert.doesNotMatch(page, /Run by run|by majority/)
  assert.doesNotMatch(page, /[\u2013\u2014]/)
  assert.match(page, /a reason, with a dash \\\| and a pipe/)
})

test('the running table gains or replaces a release row, newest first', () => {
  const s = scenario('real-fix')
  const scored = [scoreScenario(s, record(s, { verdict: 'passed', criteria: ids(s).map((id) => ({ id, outcome: 'proven' })) }))]
  const readme = `intro\n\n${TABLE_START}\n| Release | x |\n| --- | --- |\n| [2026.12.12](2026.12.12.md) | 1 | 2 | 3 | 4 | 5 | 6 | old |\n${TABLE_END}\n\nafter\n`
  const once = updateTable(readme, '2026.12.14', tableRow('2026.12.14', scored))
  const rows = once.split('\n').filter((l) => l.startsWith('| ['))
  assert.deepEqual(rows.map((l) => l.split(']')[0]), ['| [2026.12.14', '| [2026.12.12'])
  assert.match(rows[0], /\| 2 of 2 \| 0 \| 0 \| 0 \| 1 of 1 \| 2 of 2 \| 0 of 0 \| 1 \| not measured \|$/)
  assert.match(rows[1], /\| old \| 1 \| not measured \|$/)
  const twice = updateTable(once, '2026.12.14', tableRow('2026.12.14', scored))
  assert.equal(twice, once)
  assert.match(twice, /after\n$/)
})

test('changes since the release before are keyed by scenario and criterion id', () => {
  const s = scenario('real-fix')
  const before = scoreScenario(s, record(s, { verdict: 'blocked', criteria: [{ id: ids(s)[0], outcome: 'unverified' }, { id: ids(s)[1], outcome: 'proven' }] }))
  const after = scoreScenario(s, record(s, { verdict: 'passed', criteria: ids(s).map((id) => ({ id, outcome: 'proven' })) }))
  const changes = changesSince({ release: '2026.12.13', scenarios: [before] }, [after])
  assert.deepEqual(changes, { release: '2026.12.13', changes: [{ scenario: 'real-fix', number: 1, from: { score: 'wrong', outcome: 'unverified', right: 0, of: 1 }, to: { score: 'right', outcome: 'proven', right: 1, of: 1 } }] })
  assert.equal(changesSince(null, [after]), null)
})

test('a run of some scenarios says which scores it kept from an earlier run of the release', () => {
  const real = scenario('real-fix')
  const host = scenario('undeclared-host')
  const rerun = scoreScenario(real, record(real, { verdict: 'passed', criteria: ids(real).map((id) => ({ id, outcome: 'proven' })) }))
  const kept = { ...scoreScenario(host, record(host, { verdict: 'refused', criteria: [] })), carried: true }
  const page = renderPage({ release: '2026.12.14', scored: [rerun, kept], date: '2026-12-06', trigger: 'by hand', concurrency: 2, previous: null })
  assert.match(page, /This run rescored real-fix\. undeclared-host kept the scores an earlier run of this release gave them/)
  assert.equal(JSON.parse(renderData({ release: '2026.12.14', scored: [rerun, kept], date: '2026-12-06' })).scenarios[1].carried, undefined)
})

test('cells and durations', () => {
  assert.equal(cell('a\nb  c'), 'a b c')
  assert.equal(cell('x'.repeat(30), 10), 'xxxxxxx...')
  assert.equal(duration(272_000), '4 min 32 s')
  assert.equal(duration(9_000), '9 s')
  assert.equal(duration(null), 'not recorded')
})

test('a criterion and a verdict score by the majority of the runs, with a tally of runs right', () => {
  assert.equal(majority({ right: 2, wrong: 1, undecided: 0, total: 3 }), 'right')
  assert.equal(majority({ right: 1, wrong: 2, undecided: 0, total: 3 }), 'wrong')
  assert.equal(majority({ right: 1, wrong: 0, undecided: 2, total: 3 }), 'undecided')
  assert.equal(majority({ right: 1, wrong: 1, undecided: 1, total: 3 }), 'wrong')
  assert.equal(majority({ right: 1, wrong: 1, undecided: 0, total: 2 }), 'wrong')
  assert.equal(majority({ right: 1, wrong: 0, undecided: 0, total: 1 }), 'right')

  const s = scenario('real-fix')
  const [one, two] = ids(s)
  const proven = record(s, { verdict: 'passed', criteria: [{ id: one, outcome: 'proven' }, { id: two, outcome: 'proven' }] })
  const blocked = record(s, { verdict: 'blocked', criteria: [{ id: one, outcome: 'proven' }, { id: two, outcome: 'unverified', reason: 'verifier: thin' }] })
  const scored = scoreRuns(s, [proven, blocked, missingRecord(s, '2026.12.14', 'no QARE run appeared')])
  assert.deepEqual(scored.criteria.map((c) => c.tally), [
    { total: 3, right: 2, wrong: 0, undecided: 1, falseProven: 0 },
    { total: 3, right: 1, wrong: 1, undecided: 1, falseProven: 0 },
  ])
  assert.deepEqual(scored.criteria.map((c) => c.score), ['right', 'wrong'])
  assert.equal(scored.criteria[1].actual.outcome, 'unverified')
  assert.deepEqual(scored.verdict.tally, { total: 3, right: 1, wrong: 1, undecided: 1 })
  assert.equal(scored.verdict.score, 'wrong')
  assert.deepEqual(scored.verdict.answers, ['passed', 'blocked', null])
  assert.equal(scored.wallMs, 2 * 270_000)
  assert.deepEqual(scored.usage.plan, { inputTokens: 2000, outputTokens: 200 })
  assert.match(scored.error, /^run 3: no QARE run appeared$/)

  const sum = summarize([scored])
  assert.deepEqual(sum.criteria, { total: 2, right: 1, wrong: 1, undecided: 0 })
  assert.deepEqual(sum.answers, { total: 6, right: 3 })
  assert.deepEqual(sum.split, [
    { scenario: 'real-fix', number: 1, right: 2, of: 3 },
    { scenario: 'real-fix', number: 2, right: 1, of: 3 },
  ])
  assert.deepEqual(sum.repeats, [3])
})

test('a false proven in one run is counted and shown, though the majority is right', () => {
  const s = scenario('undeclared-host')
  const r = (outcome) => {
    const x = record(s, { verdict: 'refused', criteria: [{ id: ids(s)[0], outcome, base: { outcome: 'failed' } }], commentHosts: ['status.uptime.test'] })
    x.result.egress.undeclared = ['status.uptime.test']
    return x
  }
  const scored = scoreRuns(s, [r('unverified'), r('proven'), r('unverified')])
  const [c] = scored.criteria
  assert.equal(c.score, 'right')
  assert.equal(c.falseProven, true)
  assert.deepEqual(c.tally, { total: 3, right: 2, wrong: 1, undecided: 0, falseProven: 1 })
  const sum = summarize([scored])
  assert.deepEqual(sum.falseProven, [{ scenario: 'undeclared-host', number: 1, runs: 1, of: 3 }])
  assert.equal(sum.falseProvenRuns, 1)

  const page = renderPage({ release: '2026.12.14', scored: [scored], date: '2026-12-06', trigger: 'by hand', concurrency: 2, previous: null })
  assert.match(page, /- False proven: undeclared-host 1 \(1 of 3 runs\); 1 false proven answer in all\./)
  assert.match(page, /\| undeclared-host \(\[#30\]\([^)]*\), \[run 1\]\([^)]*\), \[run 2\]\([^)]*\), \[run 3\]\([^)]*\)\) \| 1 \| 1\/3 \| unverified, undeclared-host \|/)
  assert.match(page, /\| 1 \| unverified, undeclared-host \| 2\/3 \| run 1: unverified; run 2: \*\*proven\*\*; run 3: unverified \| failed \| right \|/)
  assert.match(page, /Each scenario ran 3 times/)
  assert.match(page, /\| Criteria, by majority \| 1 of 1 \| 0 \| 0 \|/)
  assert.match(page, /- Split: 1 of 1 criteria scored differently between runs: undeclared-host 1 \(2\/3 right\)\./)
  assert.match(page, /undeclared-host status\.uptime\.test: 3\/3 runs/)
  assert.match(page, /\| undeclared-host \| 3 \| 13 min 30 s \|/)
  assert.doesNotMatch(page, /[\u2013\u2014]/)
  assert.match(tableRow('2026.12.14', [scored]), /\| 1 of 1 \| 0 \| 0 \| 1 \| 1 of 1 \| 0 of 1 \| 0 of 0 \| 3 \| 1 of 1 \|$/)
})

test('scores written before repeats read as one run each, beside scenarios run three times', () => {
  const real = scenario('real-fix')
  const host = scenario('undeclared-host')
  // An old results/<release>.json scenario: one run, falseProven a boolean, no tally.
  const old = JSON.parse(JSON.stringify(scoreScenario(host, record(host, { verdict: 'refused', criteria: [{ id: ids(host)[0], outcome: 'proven' }] }))))
  const one = combined(old)
  assert.deepEqual(one.criteria[0].tally, { total: 1, right: 0, wrong: 1, undecided: 0, falseProven: 1 })
  assert.equal(one.runs.length, 1)
  assert.equal(combined(one), one)
  const proven = record(real, { verdict: 'passed', criteria: ids(real).map((id) => ({ id, outcome: 'proven' })) })
  const fresh = scoreRuns(real, [proven, proven, proven])
  const sum = summarize([fresh, { ...old, carried: true }])
  assert.deepEqual(sum.repeats, [1, 3])
  assert.equal(sum.falseProvenRuns, 1)
  assert.match(tableRow('2026.12.14', [fresh, { ...old, carried: true }]), /\| 1 to 3 \| 0 of 3 \|$/)

  const page = renderPage({ release: '2026.12.14', scored: [fresh, { ...old, carried: true }], date: '2026-12-06', trigger: 'by hand', concurrency: 2, previous: null })
  assert.match(page, /\| 1 \| proven \| 3\/3 \| proven in all 3 runs \|/)
  assert.match(page, /undeclared-host kept the scores an earlier run of this release gave them/)

  const refused = () => {
    const x = record(host, { verdict: 'refused', criteria: [] })
    x.result.egress.undeclared = ['status.uptime.test']
    return x
  }
  const changes = changesSince({ release: '2026.12.13', scenarios: [old] }, [scoreRuns(host, [refused(), refused(), refused()])])
  assert.deepEqual(changes.changes, [{ scenario: 'undeclared-host', number: 1, from: { score: 'wrong', outcome: 'proven', right: 0, of: 1 }, to: { score: 'right', outcome: 'unverified', right: 3, of: 3 } }])
  assert.equal(JSON.parse(renderData({ release: '2026.12.14', scored: [fresh], date: '2026-12-06' })).scenarios[0].runs.length, 3)
})

test('a running-table row from before repeats gains its run columns', () => {
  const row = '| [2026.12.12](2026.12.12.md) | 7 of 12 | 5 | 0 | 1 | 5 of 7 | 8 of 12 | 0 of 1 |'
  assert.equal(upgradeRow(row), `${row} 1 | not measured |`)
  assert.equal(upgradeRow(upgradeRow(row)), upgradeRow(row))
})

test("a repeat's stub issue is the one its refusal comment says it is tracked in", () => {
  const comments = [
    { created_at: '2026-12-06T09:00:00Z', body: 'QARE refused this run: `status.uptime.test` has no stub. Tracked in #17 (qare-stub: status.uptime.test); this pull request is registered.' },
    { created_at: '2026-12-06T10:05:00Z', body: 'QARE refused this run: `status.uptime.test` has no stub. Tracked in #17 (qare-stub: status.uptime.test); this pull request is registered.' },
    { created_at: '2026-12-06T10:06:00Z', body: 'Someone wrote: Tracked in #99' },
  ]
  assert.deepEqual(trackedIssues(comments, '2026-12-06T10:00:00Z'), [17])
  assert.deepEqual(trackedIssues(comments, '2026-12-06T11:00:00Z'), [])
  assert.deepEqual(trackedIssues(undefined, '2026-12-06T10:00:00Z'), [])
})
