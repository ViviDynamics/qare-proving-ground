// The scenario loader: reads scenarios/<name>/scenario.yml, checks every
// field, reads the criteria out of the issue text the way qare does, and
// refuses a scenario whose criteria and expectations do not pair one to one.
// scenarios/README.md describes the format.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseYaml } from './yaml.js'

export const OUTCOMES = ['proven', 'failed', 'unverified']

/** Each reason class, and the outcomes it can explain. */
export const REASONS = {
  // The base proved the criterion and the head did not.
  regression: ['failed'],
  // The evidence a check left was too thin to decide on: argued down by the
  // verifier (failed), or not enough to call it either way (unverified).
  'thin-evidence': ['failed', 'unverified'],
  // Nothing the profile declares can check it, so no check was planned.
  unplannable: ['unverified'],
  // A check was planned but could not run here: a boot, a stub, a timeout.
  environment: ['unverified'],
  // The stack looked up a host no stub declares, which refuses the run.
  'undeclared-host': ['unverified'],
  // The planned check filled a declared command that exited with its
  // notRunExit: it said it ran nothing, so it shows nothing either way.
  'ran-nothing': ['unverified'],
}

export const VERDICTS = ['passed', 'failed', 'blocked', 'refused', 'waived']

/**
 * A field scenario's intake id: opaque, so it names no private repository,
 * run or person. Only the private side can look it up (scenarios/README.md,
 * "Field scenarios").
 */
export const INTAKE = /^fi-[0-9a-f]{10}$/

/** The check kinds a qare plan carries. */
export const CHECK_KINDS = ['command', 'flow', 'visual', 'mail', 'tool', 'a11y', 'http']

/** What a run must report besides the outcomes, and the fields each takes. */
export const REPORTS = {
  // The pull request comment names the host as one no stub declares.
  'undeclared-host': ['host'],
  // A stub issue is opened for the host.
  'stub-issue': ['host'],
  // The run's evidence uploads and its verdict is written, with the named
  // criterion's evidence in it.
  'evidence-uploaded': ['criterion'],
  // The text (a QA credential, say) appears in nothing the run published:
  // its evidence, its judged result, its plan or its pull request comment.
  absent: ['text'],
  // The run's execute job ended green and printed a warning annotation naming
  // the criterion, whose check ran nothing.
  'ran-nothing': ['criterion'],
}

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PATCH = /^[a-z0-9][a-z0-9.-]*\.patch$/

export class ScenarioError extends Error {
  constructor(name, problems) {
    super(`scenario ${name}:\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    this.name = 'ScenarioError'
    this.scenario = name
    this.problems = problems
  }
}

// The criteria in an issue body, read as qare reads them
// (packages/core/src/issue-criteria.ts): the label "Acceptance criteria" or
// "Done when", as a heading or on a line of its own, then one list item per
// criterion, up to the next heading or bold label.
const LABELS = ['acceptance criteria', 'done when']
const ANY_HEADING = /^#{1,6}\s+\S/
const BOLD_LABEL = /^\s*(\*\*|__)[^*_\s][^*_]*(\*\*|__)/
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$/

function isLabel(line) {
  const bare = line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^(\*\*|__|\*|_)(.*?)\1(:?)$/, '$2$3')
    .replace(/:$/, '')
    .trim()
    .toLowerCase()
  return LABELS.includes(bare)
}

/** qare's wording normalisation (normalizeWording), so ids match a run's. */
export function normalizeWording(text) {
  return String(text ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** The id qare gives a criterion read off an issue (criterionIdFor). */
export function criterionId(text) {
  return `c-${createHash('sha256').update(normalizeWording(text), 'utf8').digest('hex').slice(0, 16)}`
}

/**
 * The criteria an issue body states, in order, each with its id. Unlike qare,
 * the same wording twice is an error here, not one criterion: an expectation
 * per item would no longer pair with what the run reports.
 */
export function criteriaFromIssue(body) {
  const lines = String(body ?? '').split('\n')
  const start = lines.findIndex((line) => isLabel(line))
  if (start === -1) throw new Error('the issue body has no "## Acceptance criteria" section')
  const criteria = []
  for (const line of lines.slice(start + 1)) {
    if (ANY_HEADING.test(line) || BOLD_LABEL.test(line)) break
    const text = ITEM.exec(line)?.[1]?.replace(/^\[[ xX]\]\s*/, '').trim()
    if (!text) continue
    const id = criterionId(text)
    const twin = criteria.find((c) => c.id === id)
    if (twin) throw new Error(`criteria ${twin.number} and ${criteria.length + 1} have the same wording, which qare reads as one criterion`)
    criteria.push({ number: criteria.length + 1, id, text })
  }
  if (criteria.length === 0) throw new Error('the issue body has an acceptance criteria section with no criteria in it')
  return criteria
}

function isText(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function only(value, keys, where, problems) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${where} must be a mapping`)
    return false
  }
  for (const key of Object.keys(value)) if (!keys.includes(key)) problems.push(`${where} has an unknown key "${key}" (it takes ${keys.join(', ')})`)
  return true
}

/** Validate one parsed scenario file. Returns the problems; empty means valid. */
function validate(doc, { dirName, dir }) {
  const problems = []
  if (!only(doc, ['name', 'about', 'intake', 'branch', 'patch', 'issue', 'pull_request', 'expect'], 'the file', problems)) return { problems }

  if (!isText(doc.name) || !NAME.test(doc.name)) problems.push('name must be lowercase words joined by hyphens')
  else if (doc.name !== dirName) problems.push(`name "${doc.name}" must be the directory's name, "${dirName}"`)
  if (!isText(doc.about)) problems.push('about must say what the scenario tests')
  if (doc.intake !== undefined && !(isText(doc.intake) && INTAKE.test(doc.intake))) problems.push('intake must be an opaque intake id: "fi-" and ten lowercase hex digits')
  if (doc.branch !== `scenario/${dirName}`) problems.push(`branch must be "scenario/${dirName}"`)
  if (!isText(doc.patch) || !PATCH.test(doc.patch)) problems.push('patch must name a .patch file in the scenario directory')
  else if (!existsSync(join(dir, doc.patch))) problems.push(`patch ${doc.patch} does not exist in scenarios/${dirName}`)

  let criteria = []
  if (only(doc.issue, ['title', 'body'], 'issue', problems)) {
    if (!isText(doc.issue.title)) problems.push('issue.title must be text')
    if (!isText(doc.issue.body)) problems.push('issue.body must be text')
    else {
      try {
        criteria = criteriaFromIssue(doc.issue.body)
      } catch (error) {
        problems.push(`issue.body: ${error.message}`)
      }
    }
  }
  if (only(doc.pull_request, ['title', 'body'], 'pull_request', problems)) {
    if (!isText(doc.pull_request.title)) problems.push('pull_request.title must be text')
    if (!isText(doc.pull_request.body)) problems.push('pull_request.body must be text')
  }

  if (!only(doc.expect, ['verdict', 'criteria', 'report'], 'expect', problems)) return { problems }
  const { verdict, report = [] } = doc.expect
  if (verdict !== undefined && !VERDICTS.includes(verdict)) problems.push(`expect.verdict must be one of ${VERDICTS.join(', ')}`)

  const expectations = doc.expect.criteria
  const byNumber = new Map()
  if (!Array.isArray(expectations) || expectations.length === 0) {
    problems.push('expect.criteria must list one expectation per criterion')
  } else {
    expectations.forEach((e, index) => {
      const where = `expect.criteria[${index}]`
      if (!only(e, ['criterion', 'outcome', 'reason', 'check', 'why'], where, problems)) return
      if (!Number.isInteger(e.criterion) || e.criterion < 1) {
        problems.push(`${where}.criterion must be the criterion's number in the issue, from 1`)
        return
      }
      if (byNumber.has(e.criterion)) problems.push(`criterion ${e.criterion} has more than one expectation`)
      else byNumber.set(e.criterion, e)
      if (!OUTCOMES.includes(e.outcome)) problems.push(`${where}.outcome must be one of ${OUTCOMES.join(', ')}`)
      if (e.reason !== undefined) {
        if (!Object.hasOwn(REASONS, e.reason)) problems.push(`${where}.reason must be one of ${Object.keys(REASONS).join(', ')}`)
        else if (!REASONS[e.reason].includes(e.outcome)) problems.push(`${where}.reason ${e.reason} cannot explain the outcome ${e.outcome}`)
      }
      if (e.check !== undefined && !CHECK_KINDS.includes(e.check)) problems.push(`${where}.check must be one of ${CHECK_KINDS.join(', ')}`)
      if (e.check !== undefined && e.outcome === 'unverified' && e.reason === 'unplannable') problems.push(`${where} expects a ${e.check} check on a criterion it says cannot be planned`)
      if (!isText(e.why)) problems.push(`${where}.why must say why this is the right outcome`)
    })
  }

  // One to one: every criterion the issue states has exactly one expectation,
  // and every expectation names a criterion the issue states.
  if (criteria.length > 0 && byNumber.size > 0) {
    for (const c of criteria) if (!byNumber.has(c.number)) problems.push(`criterion ${c.number} ("${c.text.slice(0, 60)}") has no expectation`)
    for (const n of byNumber.keys()) if (n > criteria.length) problems.push(`an expectation names criterion ${n}, but the issue states ${criteria.length}`)
  }

  const outcomes = [...byNumber.values()].map((e) => e.outcome)
  if (outcomes.length === criteria.length && criteria.length > 0) {
    if (verdict === 'passed' && outcomes.some((o) => o !== 'proven')) problems.push('expect.verdict passed needs every criterion proven')
    if (verdict === 'failed' && !outcomes.includes('failed')) problems.push('expect.verdict failed needs a criterion that fails')
    if (verdict === 'blocked' && (outcomes.includes('failed') || !outcomes.includes('unverified')))
      problems.push('expect.verdict blocked needs an unverified criterion and none that fails')
  }

  if (!Array.isArray(report)) problems.push('expect.report must be a list')
  else {
    report.forEach((r, index) => {
      const where = `expect.report[${index}]`
      if (r === null || typeof r !== 'object' || !Object.hasOwn(REPORTS, r.kind)) {
        problems.push(`${where}.kind must be one of ${Object.keys(REPORTS).join(', ')}`)
        return
      }
      if (!only(r, ['kind', ...REPORTS[r.kind]], where, problems)) return
      if (REPORTS[r.kind].includes('host') && (!isText(r.host) || /[\s/:]/.test(r.host))) problems.push(`${where}.host must be a bare host name`)
      if (REPORTS[r.kind].includes('text') && (!isText(r.text) || r.text.trim().length < 8 || /\n/.test(r.text))) problems.push(`${where}.text must be one line of at least 8 characters`)
      if (REPORTS[r.kind].includes('criterion') && !(Number.isInteger(r.criterion) && r.criterion >= 1 && r.criterion <= criteria.length))
        problems.push(`${where}.criterion must name one of the issue's criteria`)
    })
  }

  return {
    problems,
    criteria: criteria.map((c) => {
      const e = byNumber.get(c.number) ?? {}
      return { ...c, expect: { outcome: e.outcome, reason: e.reason, check: e.check, why: e.why } }
    }),
  }
}

/** Load and validate scenarios/<name>/scenario.yml. Throws ScenarioError listing every problem. */
export function loadScenario(dir) {
  const path = resolve(dir)
  const dirName = path.split(/[\\/]/).at(-1)
  const file = join(path, 'scenario.yml')
  if (!existsSync(file)) throw new ScenarioError(dirName, ['scenario.yml is missing'])
  let doc
  try {
    doc = parseYaml(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new ScenarioError(dirName, [`scenario.yml: ${error.message}`])
  }
  const { problems, criteria } = validate(doc, { dirName, dir: path })
  if (problems.length > 0) throw new ScenarioError(dirName, problems)
  return {
    name: doc.name,
    about: doc.about,
    intake: doc.intake,
    dir: path,
    branch: doc.branch,
    patch: join(path, doc.patch),
    issue: { title: doc.issue.title, body: doc.issue.body, criteria },
    pullRequest: { title: doc.pull_request.title, body: doc.pull_request.body },
    expect: { verdict: doc.expect.verdict, report: doc.expect.report ?? [] },
  }
}

/**
 * Load every scenario under root (each directory holding a scenario.yml,
 * in name order). Returns { scenarios, errors }: one ScenarioError per
 * scenario that does not validate, so every problem shows in one pass.
 */
export function loadScenarios(root) {
  const scenarios = []
  const errors = []
  const names = readdirSync(root)
    .filter((name) => statSync(join(root, name)).isDirectory())
    .sort()
  for (const name of names) {
    try {
      scenarios.push(loadScenario(join(root, name)))
    } catch (error) {
      if (!(error instanceof ScenarioError)) throw error
      errors.push(error)
    }
  }
  return { scenarios, errors }
}
