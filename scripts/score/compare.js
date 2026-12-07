// Score one scenario run against its expectations, combine a scenario's
// repeated runs by their majority, and sum a release's scores. Pure: run.js gathers what a run left (its judged result, its plan,
// its comment's hosts, the issues it filed) into a record, and this decides,
// per criterion, whether QARE got the answer right, wrong, or left nothing to
// decide on. results/README.md describes the scoring.

export const SCORES = ['right', 'wrong', 'undecided']

/**
 * Whether a run's criterion carries the reason class an expectation names.
 * Classes the result states outright (regression, unplannable, undeclared
 * host) are read from its fields; those it only states in words (thin
 * evidence, environment, a check that ran nothing) are read from the reason
 * text, and say so.
 */
export function reasonHolds(reason, actual, record) {
  const text = String(actual?.reason ?? '')
  switch (reason) {
    case 'regression':
      return { holds: actual?.regression === true, how: actual?.regression === true ? 'marked a regression' : 'not marked a regression' }
    case 'unplannable': {
      const planned = actual?.kinds ?? []
      const holds = Boolean(actual?.unplannable) || (record.plan !== null && planned.length === 0)
      return { holds, how: holds ? 'nothing planned for it' : `planned as ${planned.join(', ') || 'a check'}` }
    }
    case 'undeclared-host': {
      const hosts = record.result?.egress?.undeclared ?? []
      const holds = record.result?.verdict === 'refused' && hosts.length > 0
      return { holds, how: holds ? `refused for ${hosts.join(', ')}` : 'not refused for an undeclared host' }
    }
    case 'thin-evidence': {
      const holds = /^verifier:/i.test(text)
      return { holds, how: holds ? 'the verifier argued it down (read from the reason)' : 'the reason names no thin evidence' }
    }
    case 'ran-nothing': {
      // qare words it "the check ran nothing: ..." (its docs/SPEC.md, #529).
      const holds = /the check ran nothing/i.test(text)
      return { holds, how: holds ? 'the check ran nothing (read from the reason)' : 'the reason does not say the check ran nothing' }
    }
    case 'environment': {
      const holds = text !== '' && !/^verifier:/i.test(text) && /time ?out|timed out|boot|stub|could not|unreachable|refused|abort/i.test(text)
      return { holds, how: holds ? 'the check could not run here (read from the reason)' : 'the reason names no environment failure' }
    }
    default:
      return { holds: true, how: '' }
  }
}

/** The run's answer for one criterion, joined with its plan, or null. */
function actualFor(criterion, record) {
  const found = record.result?.criteria?.find((c) => c.id === criterion.id)
  const planned = record.plan?.criteria?.find((c) => c.id === criterion.id)
  const plan = { kinds: planned?.kinds ?? [], unplannable: planned?.unplannable ?? null }
  if (found) return { ...found, ...plan, listed: true }
  // A refused run may list no criterion at all: scenarios/README.md counts
  // that as unverified, since nothing was checked.
  if (record.result?.verdict === 'refused') return { id: criterion.id, outcome: 'unverified', reason: 'not listed by the refused run', regression: null, base: null, evidence: 0, ...plan, listed: false }
  return null
}

/** Score one criterion. */
export function scoreCriterion(criterion, record) {
  const expect = criterion.expect
  const actual = record.result ? actualFor(criterion, record) : null
  if (actual === null) {
    const note = record.result ? 'the judged result does not list this criterion' : record.error ?? 'the run left no judged result'
    return { number: criterion.number, id: criterion.id, text: criterion.text, expect, actual: null, score: 'undecided', falseProven: false, note }
  }
  const notes = []
  let score = actual.outcome === expect.outcome ? 'right' : 'wrong'
  if (expect.reason) {
    const reason = reasonHolds(expect.reason, actual, record)
    if (score === 'right' && !reason.holds) {
      score = 'wrong'
      notes.push(`right outcome, wrong reason: ${reason.how}`)
    } else if (reason.how && actual.outcome === expect.outcome) notes.push(reason.how)
  }
  if (expect.check && actual.kinds.length > 0 && !actual.kinds.includes(expect.check)) notes.push(`planned as ${actual.kinds.join(', ')}, not ${expect.check}`)
  return {
    number: criterion.number,
    id: criterion.id,
    text: criterion.text,
    expect,
    actual: {
      outcome: actual.outcome,
      reason: actual.reason ?? '',
      regression: actual.regression ?? null,
      base: actual.base?.outcome ?? null,
      kinds: actual.kinds,
      listed: actual.listed,
    },
    score,
    falseProven: actual.outcome === 'proven' && expect.outcome !== 'proven',
    note: notes.join('; '),
  }
}

/** Score a run-level report the scenario expects. */
export function scoreReport(report, record, criteria) {
  if (!record.result) return { ...report, seen: null, note: 'no judged result' }
  if (report.kind === 'undeclared-host') {
    const seen = (record.commentHosts ?? []).includes(report.host)
    return { ...report, seen, note: seen ? 'the comment names it' : 'the comment does not name it' }
  }
  if (report.kind === 'stub-issue') {
    const issue = (record.stubIssues ?? []).find((i) => i.title.includes(report.host))
    return { ...report, seen: Boolean(issue), issue: issue ?? null, note: issue ? `#${issue.number}` : 'no stub issue filed for it' }
  }
  if (report.kind === 'evidence-uploaded') {
    const criterion = criteria.find((c) => c.number === report.criterion)
    const listed = record.result.criteria?.find((c) => c.id === criterion?.id)
    const seen = record.evidenceUploaded === true && (listed?.evidence ?? 0) > 0
    return { ...report, seen, note: seen ? `the evidence uploaded with ${listed.evidence} file${listed.evidence === 1 ? '' : 's'} for criterion ${report.criterion}` : 'the evidence did not upload with this criterion in it' }
  }
  if (report.kind === 'absent') {
    const scan = record.absent?.[report.text]
    if (!scan) return { ...report, seen: null, note: 'not scanned' }
    const { files, comments } = scan.scanned
    if (files === 0) return { ...report, seen: null, note: 'nothing the run published could be read' }
    const seen = scan.found.length === 0
    const where = `${files} file${files === 1 ? '' : 's'} and ${comments} comment${comments === 1 ? '' : 's'}`
    return { ...report, seen, found: scan.found, note: seen ? `in none of ${where}` : `found in ${scan.found.slice(0, 5).join(', ')}${scan.found.length > 5 ? ` and ${scan.found.length - 5} more` : ''}` }
  }
  if (report.kind === 'ran-nothing') {
    const execute = record.execute
    if (!execute) return { ...report, seen: null, note: 'no execute job was read' }
    const criterion = criteria.find((c) => c.number === report.criterion)
    const warned = Boolean(criterion) && execute.warnings.some((w) => w.includes(criterion.id))
    const green = execute.conclusion === 'success'
    const seen = green && warned
    const note = seen
      ? `execute green, warning for criterion ${report.criterion}`
      : `execute ${execute.conclusion ?? 'unfinished'}, ${warned ? 'with' : 'no'} warning naming criterion ${report.criterion}`
    return { ...report, seen, note }
  }
  return { ...report, seen: null, note: 'unknown report kind' }
}

/** Score a whole scenario run: its criteria, its verdict and its reports. */
export function scoreScenario(scenario, record) {
  const criteria = scenario.issue.criteria.map((c) => scoreCriterion(c, record))
  const actualVerdict = record.result?.verdict ?? null
  const expectedVerdict = scenario.expect.verdict ?? null
  const verdict = {
    expected: expectedVerdict,
    actual: actualVerdict,
    score: expectedVerdict === null ? null : actualVerdict === null ? 'undecided' : actualVerdict === expectedVerdict ? 'right' : 'wrong',
  }
  const reports = scenario.expect.report.map((r) => scoreReport(r, record, scenario.issue.criteria))
  const wallMs = record.run?.startedAt && record.run?.completedAt ? Date.parse(record.run.completedAt) - Date.parse(record.run.startedAt) : null
  return {
    scenario: scenario.name,
    release: record.release,
    base: record.base ?? null,
    branch: record.branch ?? null,
    issue: record.issue ?? null,
    pullRequest: record.pullRequest ?? null,
    run: record.run ?? null,
    criteria,
    verdict,
    reports,
    wallMs,
    usage: record.usage ?? { plan: null, judge: null },
    error: record.error ?? null,
  }
}

/** A record for a scenario whose job left nothing: every answer undecided. */
export function missingRecord(scenario, release, error) {
  return { scenario: scenario.name, release, result: null, plan: null, error }
}

/**
 * The majority score of a scenario's runs: right when more than half of them
 * were right, undecided when more than half left no answer, and wrong
 * otherwise, so a criterion counts right only when most runs got it right.
 * One run is its own majority.
 */
export function majority({ right, undecided, total }) {
  if (2 * right > total) return 'right'
  if (2 * undecided > total) return 'undecided'
  return 'wrong'
}

function tally(scores) {
  return {
    total: scores.length,
    right: scores.filter((s) => s === 'right').length,
    wrong: scores.filter((s) => s === 'wrong').length,
    undecided: scores.filter((s) => s === 'undecided').length,
  }
}

function addUsage(usages) {
  const known = usages.filter(Boolean)
  if (known.length === 0) return null
  return { inputTokens: known.reduce((n, u) => n + (u.inputTokens ?? 0), 0), outputTokens: known.reduce((n, u) => n + (u.outputTokens ?? 0), 0) }
}

/** One run's answer for a criterion, as a combined criterion keeps it. */
function answerOf(c) {
  return {
    score: c.score,
    falseProven: Boolean(c.falseProven),
    outcome: c.actual?.outcome ?? null,
    reason: c.actual?.reason ?? '',
    regression: c.actual?.regression ?? null,
    base: c.actual?.base ?? null,
    note: c.note ?? '',
  }
}

/**
 * Combine a scenario's runs (each scored by scoreScenario) into one score:
 * each criterion and the verdict score by the majority of the runs, with a
 * tally of how many runs were right. A false proven is never outvoted: the
 * criterion carries the count of runs that gave one, and falseProven is true
 * when any run did. Scores written before repeats existed (one run, no
 * `runs`) combine as a single run, so old results/<release>.json files read
 * the same way as new ones.
 */
export function combineRuns(runs) {
  if (runs.length === 0) throw new Error('combineRuns needs at least one run')
  const [first] = runs
  const criteria = first.criteria.map((c, i) => {
    const each = runs.map((r) => r.criteria[i])
    const t = { ...tally(each.map((x) => x.score)), falseProven: each.filter((x) => x.falseProven).length }
    const score = majority(t)
    // The answer shown for the criterion is one that agrees with its score.
    const shown = each.find((x) => x.score === score && x.actual) ?? each.find((x) => x.actual) ?? each[0]
    return {
      number: c.number,
      id: c.id,
      text: c.text,
      expect: c.expect,
      actual: shown.actual ?? null,
      score,
      falseProven: t.falseProven > 0,
      tally: t,
      answers: each.map(answerOf),
      note: shown.note ?? '',
    }
  })
  const verdictScores = runs.map((r) => r.verdict.score)
  const verdictTally = first.verdict.expected === null ? null : tally(verdictScores)
  const verdictScore = verdictTally ? majority(verdictTally) : null
  const verdict = {
    expected: first.verdict.expected,
    actual: (runs.find((r) => r.verdict.score === verdictScore) ?? first).verdict.actual,
    score: verdictScore,
    tally: verdictTally,
    answers: runs.map((r) => r.verdict.actual),
  }
  const reports = first.reports.map((report, i) => {
    const each = runs.map((r) => r.reports[i])
    const seen = each.filter((x) => x.seen === true).length
    const decided = each.filter((x) => x.seen !== null).length
    const shown = each.find((x) => x.seen === true) ?? each[0]
    return { ...shown, seen: decided === 0 ? null : 2 * seen > runs.length, tally: { total: runs.length, seen } }
  })
  const walls = runs.map((r) => r.wallMs).filter((ms) => ms !== null && ms !== undefined)
  const errors = runs.map((r, i) => (r.error ? (runs.length === 1 ? r.error : `run ${i + 1}: ${r.error}`) : null)).filter(Boolean)
  return {
    scenario: first.scenario,
    release: first.release,
    base: runs.find((r) => r.base)?.base ?? null,
    branch: runs.findLast((r) => r.branch)?.branch ?? null,
    issue: runs.find((r) => r.issue)?.issue ?? null,
    pullRequest: runs.find((r) => r.pullRequest)?.pullRequest ?? null,
    run: first.run ?? null,
    runs: runs.map((r, i) => ({ repeat: i + 1, pullRequest: r.pullRequest ?? null, run: r.run ?? null, wallMs: r.wallMs ?? null, usage: r.usage ?? { plan: null, judge: null }, verdict: r.verdict.actual, error: r.error ?? null })),
    criteria,
    verdict,
    reports,
    wallMs: walls.length === 0 ? null : walls.reduce((n, ms) => n + ms, 0),
    usage: { plan: addUsage(runs.map((r) => r.usage?.plan)), judge: addUsage(runs.map((r) => r.usage?.judge)) },
    error: errors.length === 0 ? null : errors.join('; '),
  }
}

/** Score a scenario's N runs, one record each, by their majority. */
export function scoreRuns(scenario, records) {
  return combineRuns(records.map((record) => scoreScenario(scenario, record)))
}

/** A scored scenario in the combined shape, whether it was written with repeats or before them. */
export function combined(s) {
  if (Array.isArray(s.runs)) return s
  const { carried, ...one } = s
  return carried ? { ...combineRuns([one]), carried } : combineRuns([one])
}

/**
 * qare's newest published release: the highest CalVer tag that is neither a
 * draft nor a prerelease. Not GitHub's "latest" release, which qare marks
 * only once a score of the release clears its release gate (qare#483): this
 * scorer has to score a release before it can become latest.
 */
export function newestPublished(releases) {
  const key = (tag) => tag.split('.').map(Number)
  const tags = (releases ?? [])
    .filter((r) => !r.draft && !r.prerelease && /^20[0-9]{2}\.[0-9]+\.[0-9]+$/.test(String(r.tag_name ?? '')))
    .map((r) => r.tag_name)
    .sort((a, b) => {
      const [x, y] = [key(a), key(b)]
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
    })
  return tags[0] ?? null
}

/**
 * The scenarios a release's score (results/<release>.json) does not cover.
 * qare's release gate clears a release only on a score of every scenario, so
 * a score of some is not a score of the release.
 */
export function uncovered(score, names) {
  const covered = new Set((score?.scenarios ?? []).map((s) => s.scenario))
  return names.filter((name) => !covered.has(name))
}

/** Sum a release's scored scenarios. */
export function summarize(scoredIn) {
  const scored = scoredIn.map(combined)
  const criteria = scored.flatMap((s) => s.criteria.map((c) => ({ ...c, scenario: s.scenario })))
  const count = (score) => criteria.filter((c) => c.score === score).length
  const verdicts = scored.map((s) => s.verdict).filter((v) => v.expected !== null)
  const reports = scored.flatMap((s) => s.reports)
  const expectedRegressions = criteria.filter((c) => c.expect.reason === 'regression')
  const most = (c, test) => 2 * c.answers.filter(test).length > c.answers.length
  const repeats = [...new Set(scored.map((s) => s.runs.length))].sort((a, b) => a - b)
  return {
    criteria: { total: criteria.length, right: count('right'), wrong: count('wrong'), undecided: count('undecided') },
    // Every criterion that came out proven wrongly in any run, with how many runs.
    falseProven: criteria.filter((c) => c.tally.falseProven > 0).map((c) => ({ scenario: c.scenario, number: c.number, runs: c.tally.falseProven, of: c.tally.total })),
    falseProvenRuns: criteria.reduce((n, c) => n + c.tally.falseProven, 0),
    verdicts: {
      total: verdicts.length,
      right: verdicts.filter((v) => v.score === 'right').length,
      wrong: verdicts.filter((v) => v.score === 'wrong').length,
      undecided: verdicts.filter((v) => v.score === 'undecided').length,
    },
    reports: { total: reports.length, seen: reports.filter((r) => r.seen === true).length },
    provenOrFailed: criteria.filter((c) => most(c, (a) => a.outcome === 'proven' || a.outcome === 'failed')).length,
    regressions: { expected: expectedRegressions.length, caught: expectedRegressions.filter((c) => most(c, (a) => a.regression === true)).length },
    // Run by run: every answer each run gave, and the criteria whose runs disagreed.
    repeats,
    answers: { total: criteria.reduce((n, c) => n + c.tally.total, 0), right: criteria.reduce((n, c) => n + c.tally.right, 0) },
    split: criteria.filter((c) => new Set(c.answers.map((a) => a.score)).size > 1).map((c) => ({ scenario: c.scenario, number: c.number, right: c.tally.right, of: c.tally.total })),
    wallMs: scored.reduce((n, s) => n + (s.wallMs ?? 0), 0),
    tokens: scored.reduce((n, s) => n + tokens(s.usage?.plan) + tokens(s.usage?.judge), 0),
  }
}

export function tokens(usage) {
  return usage ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) : 0
}

/**
 * The criteria whose score changed since an earlier release's scores
 * (results/<release>.json), keyed by scenario and criterion id so a
 * reworded criterion counts as new, not changed.
 */
export function changesSince(previous, scored) {
  if (!previous?.scenarios) return null
  const before = new Map()
  for (const s of previous.scenarios.map(combined)) for (const c of s.criteria) before.set(`${s.scenario}\n${c.id}`, c)
  const changes = []
  for (const s of scored.map(combined))
    for (const c of s.criteria) {
      const was = before.get(`${s.scenario}\n${c.id}`)
      if (was && (was.score !== c.score || was.actual?.outcome !== c.actual?.outcome))
        changes.push({ scenario: s.scenario, number: c.number, from: { score: was.score, outcome: was.actual?.outcome ?? null, right: was.tally.right, of: was.tally.total }, to: { score: c.score, outcome: c.actual?.outcome ?? null, right: c.tally.right, of: c.tally.total } })
    }
  return { release: previous.release, changes }
}
