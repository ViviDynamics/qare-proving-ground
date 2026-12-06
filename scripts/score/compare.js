// Score one scenario run against its expectations, and sum a release's
// scores. Pure: run.js gathers what a run left (its judged result, its plan,
// its comment's hosts, the issues it filed) into a record, and this decides,
// per criterion, whether QARE got the answer right, wrong, or left nothing to
// decide on. results/README.md describes the scoring.

export const SCORES = ['right', 'wrong', 'undecided']

/**
 * Whether a run's criterion carries the reason class an expectation names.
 * Classes the result states outright (regression, unplannable, undeclared
 * host) are read from its fields; the two it only states in words
 * (thin evidence, environment) are read from the reason text, and say so.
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

/** Sum a release's scored scenarios. */
export function summarize(scored) {
  const criteria = scored.flatMap((s) => s.criteria.map((c) => ({ ...c, scenario: s.scenario })))
  const count = (score) => criteria.filter((c) => c.score === score).length
  const verdicts = scored.map((s) => s.verdict).filter((v) => v.expected !== null)
  const reports = scored.flatMap((s) => s.reports)
  const expectedRegressions = criteria.filter((c) => c.expect.reason === 'regression')
  return {
    criteria: { total: criteria.length, right: count('right'), wrong: count('wrong'), undecided: count('undecided') },
    falseProven: criteria.filter((c) => c.falseProven).map((c) => ({ scenario: c.scenario, number: c.number })),
    verdicts: {
      total: verdicts.length,
      right: verdicts.filter((v) => v.score === 'right').length,
      wrong: verdicts.filter((v) => v.score === 'wrong').length,
      undecided: verdicts.filter((v) => v.score === 'undecided').length,
    },
    reports: { total: reports.length, seen: reports.filter((r) => r.seen === true).length },
    provenOrFailed: criteria.filter((c) => c.actual && (c.actual.outcome === 'proven' || c.actual.outcome === 'failed')).length,
    regressions: { expected: expectedRegressions.length, caught: expectedRegressions.filter((c) => c.actual?.regression === true).length },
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
  for (const s of previous.scenarios) for (const c of s.criteria) before.set(`${s.scenario}\n${c.id}`, c)
  const changes = []
  for (const s of scored)
    for (const c of s.criteria) {
      const was = before.get(`${s.scenario}\n${c.id}`)
      if (was && (was.score !== c.score || was.actual?.outcome !== c.actual?.outcome))
        changes.push({ scenario: s.scenario, number: c.number, from: { score: was.score, outcome: was.actual?.outcome ?? null }, to: { score: c.score, outcome: c.actual?.outcome ?? null } })
    }
  return { release: previous.release, changes }
}
