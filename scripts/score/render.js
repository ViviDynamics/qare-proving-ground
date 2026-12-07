// Render a release's score: the page (results/<release>.md), the scores as
// data (results/<release>.json, which the next release's page compares
// against), and the release's row in the running table (results/README.md).
import { combined, summarize, tokens } from './compare.js'

const QARE = 'https://github.com/ViviDynamics/qare'
export const TABLE_START = '<!-- scoreboard:start -->'
export const TABLE_END = '<!-- scoreboard:end -->'
export const TABLE_HEAD = [
  '| Release | Criteria right | Wrong | Undecided | False proven | Verdicts right | Proven or failed | Regressions caught | Runs each | Split |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
]
// A row written before repeats existed: one run per scenario, so nothing split.
const SINGLE_RUN_CELLS = ' 1 | not measured |'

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
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const short = (text, max) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 3).trimEnd()}...` : s
}

function outcomeText(expect) {
  return [expect.outcome, expect.reason, expect.check ? `check ${expect.check}` : null].filter(Boolean).join(', ')
}

/** One run's answer: its outcome, bold when a false proven, and whether it was marked a regression. */
function answerLabel(a) {
  if (a.outcome === null) return 'no answer'
  return [a.falseProven ? `**${a.outcome}**` : a.outcome, a.regression === true ? 'regression' : null].filter(Boolean).join(', ')
}

/**
 * A criterion's answers. One run reads as before, with its reason. Several
 * runs that agree read once; runs that disagree are listed one by one. A
 * reason is shown for the runs that were not right.
 */
function answersText(c) {
  const answers = c.answers
  if (answers.length === 1) {
    const [a] = answers
    return a.outcome === null ? 'no answer' : `${answerLabel(a)}${a.reason ? ` (${a.reason})` : ''}`
  }
  const labels = answers.map(answerLabel)
  const why = (a) => (a.score !== 'right' && a.reason ? ` (${short(a.reason, 140)})` : '')
  if (new Set(labels).size === 1) {
    const i = answers.findIndex((a) => a.score !== 'right' && a.reason)
    return `${labels[0]} in all ${answers.length} runs${i === -1 ? '' : `; run ${i + 1}${why(answers[i])}`}`
  }
  return answers.map((a, i) => `run ${i + 1}: ${labels[i]}${why(a)}`).join('; ')
}

function baseText(c) {
  const bases = [...new Set(c.answers.filter((a) => a.outcome !== null).map((a) => a.base ?? 'not compared'))].map((b) => b.replace('not-compared', 'not compared'))
  return bases.length === 0 ? 'not compared' : bases.join(', ')
}

function noteText(c) {
  const notes = c.answers.map((a, i) => ({ note: a.note, i })).filter((x) => x.note)
  if (notes.length === 0) return ''
  if (c.answers.length === 1 || (notes.length === c.answers.length && new Set(notes.map((x) => x.note)).size === 1)) return notes[0].note
  return notes.map((x) => `run ${x.i + 1}: ${x.note}`).join('; ')
}

const right = (t) => `${t.right}/${t.total}`

function scenarioLinks(s) {
  const links = []
  const prs = new Map()
  for (const r of s.runs ?? []) if (r.pullRequest) prs.set(r.pullRequest.number, r.pullRequest.url)
  if (prs.size === 0 && s.pullRequest) prs.set(s.pullRequest.number, s.pullRequest.url)
  for (const [n, url] of prs) links.push(`[#${n}](${url})`)
  const runs = (s.runs ?? []).filter((r) => r.run)
  if (runs.length === 1 && (s.runs ?? []).length === 1) links.push(`[run](${runs[0].run.url})`)
  else for (const r of runs) links.push(`[run ${r.repeat}](${r.run.url})`)
  return links.length > 0 ? ` (${links.join(', ')})` : ''
}

function carriedNote(scored) {
  const carried = scored.filter((s) => s.carried).map((s) => s.scenario)
  if (carried.length === 0) return []
  return [`This run rescored ${scored.filter((s) => !s.carried).map((s) => s.scenario).join(', ')}. ${carried.join(', ')} kept the scores an earlier run of this release gave them, with that run's links.`, '']
}

function repeatsText(repeats) {
  if (repeats.length === 0) return ''
  return repeats.length === 1 ? String(repeats[0]) : `${repeats[0]} to ${repeats.at(-1)}`
}

function falseProvenText(f) {
  return `${f.scenario} ${f.number}${f.of > 1 ? ` (${of(f.runs, f.of)} runs)` : ''}`
}

/** The page for one release. */
export function renderPage({ release, scored: scoredIn, date, trigger, concurrency, previous }) {
  const scored = scoredIn.map(combined)
  const sum = summarize(scored)
  const repeated = sum.repeats.some((n) => n > 1)
  const bases = [...new Set(scored.map((s) => s.base?.sha).filter(Boolean))].map((sha) => `\`${sha.slice(0, 7)}\``)
  const each = repeated
    ? ` Each scenario ran ${repeatsText(sum.repeats)} times, one QARE run after another on its pull request, each on a fresh commit of the same tree, and each criterion and verdict scores by the majority of its runs: right when more than half the runs were right, undecided when more than half left no answer, wrong otherwise. A false proven in any run is counted, whatever the majority.`
    : ''
  const lines = [
    `# qare ${release}`,
    '',
    `Every scenario run through the full pull request pipeline pinned to [qare ${release}](${QARE}/releases/tag/${release}), on ${date}${bases.length > 0 ? `, with main at ${bases.join(', ')}` : ''}. ${trigger ? `Started ${trigger}. ` : ''}At most ${concurrency} QARE run${concurrency === 1 ? '' : 's'} went at once.${each} Written by the scorer, \`scripts/score\` ([results/README.md](README.md)).`,
    '',
    ...carriedNote(scoredIn),
    `Expectations are what a correct QARE does ([scenarios/README.md](../scenarios/README.md)). A false proven in any run keeps qare from publishing the release as its latest until the owner overrides it, naming the scenario ([qare's release gate](${QARE}/blob/main/docs/pipeline.md#releases-and-the-gate)); a score that leaves out a scenario clears nothing.`,
    '',
    '## Score',
    '',
    '| | Right | Wrong | Undecided |',
    '| --- | --- | --- | --- |',
    `| Criteria${repeated ? ', by majority' : ''} | ${of(sum.criteria.right, sum.criteria.total)} | ${sum.criteria.wrong} | ${sum.criteria.undecided} |`,
    `| Verdicts${repeated ? ', by majority' : ''} | ${of(sum.verdicts.right, sum.verdicts.total)} | ${sum.verdicts.wrong} | ${sum.verdicts.undecided} |`,
    '',
    `- False proven: ${sum.falseProven.length === 0 ? (repeated ? 'none, in any run' : 'none') : `${sum.falseProven.map(falseProvenText).join(', ')}${repeated ? `; ${plural(sum.falseProvenRuns, 'false proven answer')} in all` : ''}`}.`,
  ]
  if (repeated) {
    lines.push(
      `- Run by run: ${of(sum.answers.right, sum.answers.total)} answers right (${percent(sum.answers.right, sum.answers.total)}).`,
      `- Split: ${sum.split.length === 0 ? `none; every criterion scored the same in every run` : `${of(sum.split.length, sum.criteria.total)} criteria scored differently between runs: ${sum.split.map((x) => `${x.scenario} ${x.number} (${x.right}/${x.of} right)`).join(', ')}`}.`,
    )
  }
  lines.push(
    `- Proven or failed: ${of(sum.provenOrFailed, sum.criteria.total)} criteria (${percent(sum.provenOrFailed, sum.criteria.total)}) ended decided${repeated ? ' in most runs' : ''}; the rest ended unverified or with no answer.`,
    `- Regressions caught: ${of(sum.regressions.caught, sum.regressions.expected)} planted regression${sum.regressions.expected === 1 ? '' : 's'} came out marked as one${repeated ? ' in most runs' : ''}.`,
    `- Run-level reports seen: ${of(sum.reports.seen, sum.reports.total)}.`,
    `- Wall time, all runs added up: ${duration(sum.wallMs)}. Model tokens, plan and judge: ${number(sum.tokens)}.`,
    '',
  )

  // False proven first: the answer a gate will one day refuse a release for.
  // Any run's false proven is listed, even one the majority outvotes.
  const falseProven = scored.flatMap((s) => s.criteria.filter((c) => c.tally.falseProven > 0).map((c) => ({ s, c })))
  lines.push('## False proven', '')
  if (falseProven.length === 0) lines.push(`None: no criterion came out proven that a correct run does not prove${repeated ? ', in any run' : ''}.`, '')
  else {
    lines.push('| Scenario | # | Runs false proven | Expected | Actual | Base |', '| --- | --- | --- | --- | --- | --- |')
    for (const { s, c } of falseProven) lines.push(`| ${s.scenario}${scenarioLinks(s)} | ${c.number} | ${c.tally.falseProven}/${c.tally.total} | ${cell(outcomeText(c.expect))} | ${cell(answersText(c), 500)} | ${baseText(c)} |`)
    lines.push('')
  }

  if (previous) {
    const was = (x) => `${x.outcome ?? 'no answer'} (${x.score}${x.of > 1 ? `, ${x.right}/${x.of} right` : ''})`
    lines.push(`## Since ${previous.release}`, '')
    if (previous.changes.length === 0) lines.push(`No criterion's answer changed since [${previous.release}](${previous.release}.md).`, '')
    else {
      lines.push('| Scenario | # | Was | Now |', '| --- | --- | --- | --- |')
      for (const ch of previous.changes) lines.push(`| ${ch.scenario} | ${ch.number} | ${was(ch.from)} | ${was(ch.to)} |`)
      lines.push('')
    }
  }

  lines.push('## Criteria', '', '| Scenario | # | Expected | Runs right | Actual | Base | Score | Note |', '| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const s of scored) {
    s.criteria.forEach((c, i) => {
      const name = i === 0 ? `[${s.scenario}](../scenarios/${s.scenario}/scenario.yml)${scenarioLinks(s)}` : ''
      lines.push(`| ${name} | ${c.number} | ${cell(outcomeText(c.expect))} | ${right(c.tally)} | ${cell(answersText(c), repeated ? 500 : 220)} | ${baseText(c)} | ${c.score} | ${cell(noteText(c), repeated ? 400 : 220)} |`)
    })
  }
  lines.push('')

  lines.push('## Verdicts and run-level reports', '', '| Scenario | Expected verdict | Actual | Runs right | Score | Run-level reports |', '| --- | --- | --- | --- | --- | --- |')
  for (const s of scored) {
    const n = s.runs.length
    const reports = s.reports
      .map((r) => {
        const seen = n > 1 ? `${r.tally.seen}/${n} runs` : r.seen === true ? 'yes' : r.seen === false ? 'no' : 'undecided'
        return `${r.kind} ${r.host ?? (r.text ? `\`${r.text}\`` : `criterion ${r.criterion}`)}: ${seen} (${r.issue ? `[#${r.issue.number}](${r.issue.url})` : r.note})`
      })
      .join('; ')
    const answers = s.verdict.answers.map((a) => a ?? 'none')
    const actual = new Set(answers).size === 1 ? answers[0] : answers.join(', ')
    lines.push(`| ${s.scenario} | ${s.verdict.expected ?? 'not stated'} | ${actual} | ${s.verdict.tally ? right(s.verdict.tally) : 'not scored'} | ${s.verdict.score ?? 'not scored'} | ${cell(reports, 400)} |`)
  }
  lines.push('')

  lines.push('## Cost', '', '| Scenario | Runs | Wall time | Plan tokens (input / output) | Judge tokens (input / output) | Total tokens |', '| --- | --- | --- | --- | --- | --- |')
  for (const s of scored) {
    const retried = s.runs.filter((r) => r.run?.attempt > 1).map((r) => (s.runs.length > 1 ? `run ${r.repeat} attempt ${r.run.attempt}` : `attempt ${r.run.attempt}`))
    lines.push(`| ${s.scenario} | ${s.runs.length} | ${duration(s.wallMs)}${retried.length > 0 ? ` (${retried.join(', ')})` : ''} | ${usage(s.usage?.plan)} | ${usage(s.usage?.judge)} | ${number(tokens(s.usage?.plan) + tokens(s.usage?.judge))} |`)
  }
  lines.push('', `Wall time is the QARE workflow run, from its start to its end${repeated ? ', added up over a scenario\'s runs' : ''}. A run that ended with no verdict is run once more, and its last attempt is the one timed and scored.`, '')

  const errors = scored.filter((s) => s.error)
  if (errors.length > 0) {
    lines.push('## Runs that left no answer', '')
    for (const s of errors) lines.push(`- ${s.scenario}: ${cell(s.error, 600)}`)
    lines.push('')
  }
  return lines.join('\n')
}

/** The release's scores as data, for the next release to compare against. */
export function renderData({ release, scored, date }) {
  const scenarios = scored.map(combined).map(({ carried, ...s }) => s)
  return `${JSON.stringify({ release, date, summary: summarize(scored), scenarios }, null, 2)}\n`
}

/** The release's row in the running table. */
export function tableRow(release, scored) {
  const sum = summarize(scored)
  const repeated = sum.repeats.some((n) => n > 1)
  return `| [${release}](${release}.md) | ${of(sum.criteria.right, sum.criteria.total)} | ${sum.criteria.wrong} | ${sum.criteria.undecided} | ${sum.falseProvenRuns} | ${of(sum.verdicts.right, sum.verdicts.total)} | ${of(sum.provenOrFailed, sum.criteria.total)} | ${of(sum.regressions.caught, sum.regressions.expected)} | ${repeatsText(sum.repeats)} | ${repeated ? of(sum.split.length, sum.criteria.total) : 'not measured'} |`
}

/** A row written before the table had its repeat columns, given them: one run each. */
export function upgradeRow(row) {
  const cells = row.trim().split('|').length - 2
  const want = TABLE_HEAD[0].split('|').length - 2
  return cells === want - 2 ? `${row.trimEnd()}${SINGLE_RUN_CELLS}` : row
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
    .map(upgradeRow)
  rows.push(row)
  rows.sort((a, b) => {
    const [x, y] = [releaseKey(a), releaseKey(b)]
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]
  })
  return `${readme.slice(0, start + TABLE_START.length)}\n${[...TABLE_HEAD, ...rows].join('\n')}\n${readme.slice(end)}`
}
