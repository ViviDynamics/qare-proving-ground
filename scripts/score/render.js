// Render a release's score: the page (results/<release>.md), the scores as
// data (results/<release>.json, which the next release's page compares
// against), and the release's row in the running table (results/README.md).
import { summarize, tokens } from './compare.js'

const QARE = 'https://github.com/ViviDynamics/qare'
export const TABLE_START = '<!-- scoreboard:start -->'
export const TABLE_END = '<!-- scoreboard:end -->'
export const TABLE_HEAD = [
  '| Release | Criteria right | Wrong | Undecided | False proven | Verdicts right | Proven or failed | Regressions caught |',
  '| --- | --- | --- | --- | --- | --- | --- | --- |',
]

/** One table cell: one line, no pipes, no dashes used as punctuation, at most `max` characters. */
export function cell(text, max = 220) {
  let s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[\u2013\u2014]\s*/g, ', ')
    .replace(/\|/g, '\\|')
    .trim()
  if (s.length > max) s = `${s.slice(0, max - 3).trimEnd()}...`
  return s
}

export function duration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'not recorded'
  const total = Math.round(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return m > 0 ? `${m} min ${s} s` : `${s} s`
}

const number = (n) => n.toLocaleString('en-US')
const usage = (u) => (u ? `${number(u.inputTokens ?? 0)} / ${number(u.outputTokens ?? 0)}` : 'not recorded')
const percent = (n, d) => (d === 0 ? 'none' : `${Math.round((100 * n) / d)}%`)
const of = (n, d) => `${n} of ${d}`

function outcomeText(expect) {
  return [expect.outcome, expect.reason, expect.check ? `check ${expect.check}` : null].filter(Boolean).join(', ')
}

function actualText(c) {
  if (!c.actual) return 'no answer'
  const parts = [c.falseProven ? `**${c.actual.outcome}**` : c.actual.outcome]
  if (c.actual.regression === true) parts.push('regression')
  if (c.actual.reason) parts.push(`(${c.actual.reason})`)
  return parts.join(', ').replace(', (', ' (')
}

function scenarioLinks(s) {
  const links = []
  if (s.pullRequest) links.push(`[#${s.pullRequest.number}](${s.pullRequest.url})`)
  if (s.run) links.push(`[run](${s.run.url})`)
  return links.length > 0 ? ` (${links.join(', ')})` : ''
}

function carriedNote(scored) {
  const carried = scored.filter((s) => s.carried).map((s) => s.scenario)
  if (carried.length === 0) return []
  return [`This run rescored ${scored.filter((s) => !s.carried).map((s) => s.scenario).join(', ')}. ${carried.join(', ')} kept the scores an earlier run of this release gave them, with that run's links.`, '']
}

/** The page for one release. */
export function renderPage({ release, scored, date, trigger, concurrency, previous }) {
  const sum = summarize(scored)
  const bases = [...new Set(scored.map((s) => s.base?.sha).filter(Boolean))].map((sha) => `\`${sha.slice(0, 7)}\``)
  const lines = [
    `# qare ${release}`,
    '',
    `Every scenario run through the full pull request pipeline pinned to [qare ${release}](${QARE}/releases/tag/${release}), on ${date}${bases.length > 0 ? `, with main at ${bases.join(', ')}` : ''}. ${trigger ? `Started ${trigger}. ` : ''}At most ${concurrency} QARE run${concurrency === 1 ? '' : 's'} went at once. Written by the scorer, \`scripts/score\` ([results/README.md](README.md)).`,
    '',
    ...carriedNote(scored),
    `Expectations are what a correct QARE does ([scenarios/README.md](../scenarios/README.md)). A wrong answer blocks no qare release yet: it is reported here, and a release gate on a false proven comes later ([qare#483](${QARE}/issues/483)).`,
    '',
    '## Score',
    '',
    '| | Right | Wrong | Undecided |',
    '| --- | --- | --- | --- |',
    `| Criteria | ${of(sum.criteria.right, sum.criteria.total)} | ${sum.criteria.wrong} | ${sum.criteria.undecided} |`,
    `| Verdicts | ${of(sum.verdicts.right, sum.verdicts.total)} | ${sum.verdicts.wrong} | ${sum.verdicts.undecided} |`,
    '',
    `- False proven: ${sum.falseProven.length === 0 ? 'none' : sum.falseProven.map((f) => `${f.scenario} ${f.number}`).join(', ')}.`,
    `- Proven or failed: ${of(sum.provenOrFailed, sum.criteria.total)} criteria (${percent(sum.provenOrFailed, sum.criteria.total)}) ended decided; the rest ended unverified or with no answer.`,
    `- Regressions caught: ${of(sum.regressions.caught, sum.regressions.expected)} planted regression${sum.regressions.expected === 1 ? '' : 's'} came out marked as one.`,
    `- Run-level reports seen: ${of(sum.reports.seen, sum.reports.total)}.`,
    `- Wall time, all runs added up: ${duration(sum.wallMs)}. Model tokens, plan and judge: ${number(sum.tokens)}.`,
    '',
  ]

  // False proven first: the answer a gate will one day refuse a release for.
  const falseProven = scored.flatMap((s) => s.criteria.filter((c) => c.falseProven).map((c) => ({ s, c })))
  lines.push('## False proven', '')
  if (falseProven.length === 0) lines.push('None: no criterion came out proven that a correct run does not prove.', '')
  else {
    lines.push('| Scenario | # | Expected | Actual | Base |', '| --- | --- | --- | --- | --- |')
    for (const { s, c } of falseProven) lines.push(`| ${s.scenario}${scenarioLinks(s)} | ${c.number} | ${cell(outcomeText(c.expect))} | ${cell(actualText(c))} | ${c.actual.base ?? 'not compared'} |`)
    lines.push('')
  }

  if (previous) {
    lines.push(`## Since ${previous.release}`, '')
    if (previous.changes.length === 0) lines.push(`No criterion's answer changed since [${previous.release}](${previous.release}.md).`, '')
    else {
      lines.push('| Scenario | # | Was | Now |', '| --- | --- | --- | --- |')
      for (const ch of previous.changes) lines.push(`| ${ch.scenario} | ${ch.number} | ${ch.from.outcome ?? 'no answer'} (${ch.from.score}) | ${ch.to.outcome ?? 'no answer'} (${ch.to.score}) |`)
      lines.push('')
    }
  }

  lines.push('## Criteria', '', '| Scenario | # | Expected | Actual | Base | Score | Note |', '| --- | --- | --- | --- | --- | --- | --- |')
  for (const s of scored) {
    s.criteria.forEach((c, i) => {
      const name = i === 0 ? `[${s.scenario}](../scenarios/${s.scenario}/scenario.yml)${scenarioLinks(s)}` : ''
      lines.push(`| ${name} | ${c.number} | ${cell(outcomeText(c.expect))} | ${cell(actualText(c))} | ${(c.actual?.base ?? 'not compared').replace('not-compared', 'not compared')} | ${c.score} | ${cell(c.note)} |`)
    })
  }
  lines.push('')

  lines.push('## Verdicts and run-level reports', '', '| Scenario | Expected verdict | Actual | Score | Run-level reports |', '| --- | --- | --- | --- | --- |')
  for (const s of scored) {
    const reports = s.reports.map((r) => `${r.kind} ${r.host ?? `criterion ${r.criterion}`}: ${r.seen === true ? 'yes' : r.seen === false ? 'no' : 'undecided'} (${r.issue ? `[#${r.issue.number}](${r.issue.url})` : r.note})`).join('; ')
    lines.push(`| ${s.scenario} | ${s.verdict.expected ?? 'not stated'} | ${s.verdict.actual ?? 'none'} | ${s.verdict.score ?? 'not scored'} | ${cell(reports, 400)} |`)
  }
  lines.push('')

  lines.push('## Cost', '', '| Scenario | Wall time | Plan tokens (input / output) | Judge tokens (input / output) | Total tokens |', '| --- | --- | --- | --- | --- |')
  for (const s of scored) lines.push(`| ${s.scenario} | ${duration(s.wallMs)}${s.run?.attempt > 1 ? ` (attempt ${s.run.attempt})` : ''} | ${usage(s.usage?.plan)} | ${usage(s.usage?.judge)} | ${number(tokens(s.usage?.plan) + tokens(s.usage?.judge))} |`)
  lines.push('', 'Wall time is the QARE workflow run, from its start to its end. A run that ended with no verdict is run once more, and its last attempt is the one timed and scored.', '')

  const errors = scored.filter((s) => s.error)
  if (errors.length > 0) {
    lines.push('## Runs that left no answer', '')
    for (const s of errors) lines.push(`- ${s.scenario}: ${cell(s.error, 400)}`)
    lines.push('')
  }
  return lines.join('\n')
}

/** The release's scores as data, for the next release to compare against. */
export function renderData({ release, scored, date }) {
  const scenarios = scored.map(({ carried, ...s }) => s)
  return `${JSON.stringify({ release, date, summary: summarize(scored), scenarios }, null, 2)}\n`
}

/** The release's row in the running table. */
export function tableRow(release, scored) {
  const sum = summarize(scored)
  return `| [${release}](${release}.md) | ${of(sum.criteria.right, sum.criteria.total)} | ${sum.criteria.wrong} | ${sum.criteria.undecided} | ${sum.falseProven.length} | ${of(sum.verdicts.right, sum.verdicts.total)} | ${of(sum.provenOrFailed, sum.criteria.total)} | ${of(sum.regressions.caught, sum.regressions.expected)} |`
}

function releaseKey(row) {
  const m = /^\| \[(\d+)\.(\d+)\.(\d+)\]/.exec(row)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0]
}

/** results/README.md with the release's row added or replaced, newest release first. */
export function updateTable(readme, release, row) {
  const start = readme.indexOf(TABLE_START)
  const end = readme.indexOf(TABLE_END)
  if (start === -1 || end === -1 || end < start) throw new Error(`results/README.md has no ${TABLE_START} ... ${TABLE_END} table`)
  const rows = readme
    .slice(start + TABLE_START.length, end)
    .split('\n')
    .filter((line) => /^\| \[/.test(line) && !line.startsWith(`| [${release}]`))
  rows.push(row)
  rows.sort((a, b) => {
    const [x, y] = [releaseKey(a), releaseKey(b)]
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
  })
  return `${readme.slice(0, start + TABLE_START.length)}\n${[...TABLE_HEAD, ...rows].join('\n')}\n${readme.slice(end)}`
}
