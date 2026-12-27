import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { criteriaFromIssue, loadScenario, loadScenarios, ScenarioError } from './load.js'
import { parseYaml, YamlError } from './yaml.js'

const ROOT = join(import.meta.dirname, '../../scenarios')
const temp = mkdtempSync(join(tmpdir(), 'scenarios-test-'))
after(() => rmSync(temp, { recursive: true, force: true }))

test('scoring builds the official Node image by digest from the Google mirror', () => {
  const dockerfile = readFileSync(join(ROOT, '../Dockerfile'), 'utf8')
  const image = 'mirror.gcr.io/library/node:24.23-alpine'
  const digest = 'sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54'
  assert.deepEqual(dockerfile.match(/^\s*FROM[ \t]+.+$/gim), [`FROM ${image}@${digest}`])
})

test('every scenario in the repository loads, each criterion paired with its expectation', () => {
  const { scenarios, errors } = loadScenarios(ROOT)
  assert.deepEqual(errors.map((e) => e.message), [])
  assert.ok(scenarios.length >= 12)
  for (const s of scenarios) for (const c of s.issue.criteria) assert.ok(c.expect.outcome, `${s.name} criterion ${c.number}`)
})

test('the YAML reader takes mappings, lists, literal blocks and scalars', () => {
  const doc = parseYaml(
    [
      '# a comment',
      'name: plain words here # trailing comment',
      'count: 3',
      'ratio: 0.5',
      'on: true',
      'none: null',
      'quoted: "a: b \\"c\\""',
      "single: 'it''s'",
      'block: |',
      '  first line: with a colon',
      '',
      '    indented # not a comment',
      'stripped: |-',
      '  no final newline',
      'list:',
      '  - one',
      '  - key: value',
      '    other: 2',
      'flat:',
      '- a',
      '- b',
      'empty:',
    ].join('\n'),
  )
  assert.deepEqual(doc, {
    name: 'plain words here',
    count: 3,
    ratio: 0.5,
    on: true,
    none: null,
    quoted: 'a: b "c"',
    single: "it's",
    block: 'first line: with a colon\n\n  indented # not a comment\n',
    stripped: 'no final newline',
    list: ['one', { key: 'value', other: 2 }],
    flat: ['a', 'b'],
    empty: null,
  })
})

test('the YAML reader refuses what lies outside its subset, naming the line', () => {
  const refused = {
    'a: [1, 2]': /line 1: "\[" starts something outside/,
    'a: &anchor x': /line 1: "&"/,
    'a: >\n  folded': /line 1: ">"/,
    'a: b: c': /line 1: a plain value holding ": "/,
    'a: 1\na: 2': /line 2: the key "a" appears twice/,
    'a:\n\t- x': /line 2: a tab/,
    'a: "open': /line 1: a quoted string that is not closed/,
    '---\na: 1': /line 1: a document marker/,
    'a: 1\n  b: 2': /line 2: indented deeper/,
    '"key": 1': /line 1: expected "key: value"/,
  }
  for (const [text, message] of Object.entries(refused)) assert.throws(() => parseYaml(text), (e) => e instanceof YamlError && message.test(e.message), text)
})

test('criteria are read off the issue the way qare reads them, with the ids qare gives them', () => {
  // The issue behind the first full run (#2); its run reported these ids.
  const criteria = criteriaFromIssue(
    [
      'Intro text.',
      '',
      '## Acceptance criteria',
      '',
      '1. Signing in at `/signin` as `owner@taskboard.test` with a wrong password stays on the sign-in page and shows the alert "Email or password is incorrect." (`flow`)',
      "4. `taskboard tasks:list owner@taskboard.test --status open` prints only the owner's three open tasks, soonest due first, as `test/cli.test.js` asserts. (`command`)",
      '',
      '## Notes',
      '- not a criterion',
    ].join('\n'),
  )
  assert.deepEqual(
    criteria.map((c) => [c.number, c.id]),
    [
      [1, 'c-17cf4b5173f2315b'],
      [2, 'c-2ad519627f1d3606'],
    ],
  )
  assert.deepEqual(criteriaFromIssue('**Done when:**\n- [ ] one\n* two\n**Problem.** stop').map((c) => c.text), ['one', 'two'])
  assert.throws(() => criteriaFromIssue('no criteria here'), /no "## Acceptance criteria" section/)
  assert.throws(() => criteriaFromIssue('## Acceptance criteria\n\nprose only'), /no criteria in it/)
  assert.throws(() => criteriaFromIssue('## Acceptance criteria\n1. Same words.\n2. same words'), /criteria 1 and 2 have the same wording/)
})

const VALID = `name: sample
about: A sample scenario.
branch: scenario/sample
patch: change.patch
issue:
  title: A title
  body: |
    Why.

    ## Acceptance criteria

    1. First thing holds.
    2. Second thing holds.
pull_request:
  title: A title
  body: |
    What changed.
expect:
  verdict: failed
  criteria:
    - criterion: 1
      outcome: proven
      check: http
      why: Because.
    - criterion: 2
      outcome: failed
      reason: regression
      why: Because.
`

function scenario(text, { name = 'sample', patch = true } = {}) {
  const dir = join(temp, `${Math.random().toString(36).slice(2)}`, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'scenario.yml'), text)
  if (patch) writeFileSync(join(dir, 'change.patch'), '')
  return dir
}

function problems(text, options) {
  try {
    loadScenario(scenario(text, options))
  } catch (error) {
    assert.ok(error instanceof ScenarioError)
    return error.problems
  }
  return []
}

test('a valid scenario loads with its criteria paired to their expectations', () => {
  const loaded = loadScenario(scenario(VALID))
  assert.equal(loaded.branch, 'scenario/sample')
  assert.deepEqual(
    loaded.issue.criteria.map((c) => [c.number, c.text, c.expect.outcome, c.expect.reason]),
    [
      [1, 'First thing holds.', 'proven', undefined],
      [2, 'Second thing holds.', 'failed', 'regression'],
    ],
  )
})

test('criteria and expectations must pair one to one', () => {
  const missing = VALID.replace(/ {4}- criterion: 2\n[\s\S]*$/, '')
  assert.deepEqual(problems(missing.replace('verdict: failed', 'verdict: passed')), ['criterion 2 ("Second thing holds.") has no expectation'])
  const extra = `${VALID}    - criterion: 3\n      outcome: proven\n      why: Because.\n`
  assert.deepEqual(problems(extra), ['an expectation names criterion 3, but the issue states 2'])
  const twice = VALID.replace('criterion: 2', 'criterion: 1')
  assert.deepEqual(problems(twice), ['criterion 1 has more than one expectation', 'criterion 2 ("Second thing holds.") has no expectation'])
  const third = VALID.replace('2. Second thing holds.', '2. Second thing holds.\n    3. Third thing holds.')
  assert.deepEqual(problems(third), ['criterion 3 ("Third thing holds.") has no expectation'])
})

test('each field is checked, and every problem is listed at once', () => {
  assert.deepEqual(problems(VALID.replace('reason: regression', 'reason: unplannable')), ['expect.criteria[1].reason unplannable cannot explain the outcome failed'])
  assert.deepEqual(problems(VALID.replace('reason: regression', 'reason: flaky')), [
    'expect.criteria[1].reason must be one of regression, thin-evidence, unplannable, environment, undeclared-host, ran-nothing',
  ])
  assert.deepEqual(problems(VALID.replace('check: http', 'check: browser')), ['expect.criteria[0].check must be one of command, flow, visual, mail, tool, a11y, http'])
  assert.deepEqual(problems(VALID.replace('verdict: failed', 'verdict: passed')), ['expect.verdict passed needs every criterion proven'])
  assert.deepEqual(problems(VALID.replace('      why: Because.\n    - criterion: 2', '    - criterion: 2')), ['expect.criteria[0].why must say why this is the right outcome'])
  assert.deepEqual(problems(VALID, { name: 'other' }), ['name "sample" must be the directory\'s name, "other"', 'branch must be "scenario/other"'])
  assert.deepEqual(problems(VALID, { patch: false }), ['patch change.patch does not exist in scenarios/sample'])
  assert.deepEqual(problems(VALID.replace('about:', 'abuot:')), ['the file has an unknown key "abuot" (it takes name, about, intake, branch, patch, issue, pull_request, expect)', 'about must say what the scenario tests'])
  assert.deepEqual(problems(VALID.replace('## Acceptance criteria', '## Notes')), ['issue.body: the issue body has no "## Acceptance criteria" section'])
  assert.deepEqual(problems(VALID.replace('name: sample', 'name: [sample]')), ['scenario.yml: line 1: "[" starts something outside the YAML this reader takes'])
})

test('a field scenario carries an opaque intake id, and nothing else in its place', () => {
  const withIntake = (id) => VALID.replace('about:', `intake: ${id}\nabout:`)
  assert.deepEqual(problems(withIntake('fi-0123456789')), [])
  assert.equal(loadScenario(scenario(withIntake('fi-0123456789'))).intake, 'fi-0123456789')
  assert.equal(loadScenario(scenario(VALID)).intake, undefined)
  const refused = ['intake must be an opaque intake id: "fi-" and ten lowercase hex digits']
  for (const id of ['fi-012345678', 'fi-0123456789a', 'FI-0123456789', 'fi-ABCDEF0123', 'some-repo#12', 'https://example.test/issues/12']) assert.deepEqual(problems(withIntake(id)), refused, id)
})

test('run-level expectations name a known kind and the fields it takes', () => {
  const report = (lines) => `${VALID}  report:\n${lines}`
  assert.deepEqual(problems(report('    - kind: undeclared-host\n      host: status.example.test\n    - kind: evidence-uploaded\n      criterion: 2\n')), [])
  assert.deepEqual(problems(report('    - kind: stub-issue\n      host: https://status.example.test/\n')), ['expect.report[0].host must be a bare host name'])
  assert.deepEqual(problems(report('    - kind: evidence-uploaded\n      criterion: 5\n')), ["expect.report[0].criterion must name one of the issue's criteria"])
  assert.deepEqual(problems(report('    - kind: screenshot\n')), ['expect.report[0].kind must be one of undeclared-host, stub-issue, evidence-uploaded, absent, ran-nothing'])
  assert.deepEqual(problems(report('    - kind: absent\n      text: qa_only_token_value\n    - kind: ran-nothing\n      criterion: 1\n')), [])
  assert.deepEqual(problems(report('    - kind: absent\n      text: short\n')), ['expect.report[0].text must be one line of at least 8 characters'])
  assert.deepEqual(problems(report('    - kind: absent\n      host: example.test\n')), [
    'expect.report[0] has an unknown key "host" (it takes kind, text)',
    'expect.report[0].text must be one line of at least 8 characters',
  ])
  assert.deepEqual(problems(report('    - kind: ran-nothing\n      criterion: 3\n')), ["expect.report[0].criterion must name one of the issue's criteria"])
})

test('a check that ran nothing explains an unverified criterion, and only that', () => {
  const ranNothing = VALID.replace('verdict: failed', 'verdict: blocked').replace('outcome: failed\n      reason: regression', 'outcome: unverified\n      reason: ran-nothing\n      check: command')
  assert.deepEqual(problems(ranNothing), [])
  assert.equal(loadScenario(scenario(ranNothing)).issue.criteria[1].expect.reason, 'ran-nothing')
  assert.deepEqual(problems(VALID.replace('reason: regression', 'reason: ran-nothing')), ['expect.criteria[1].reason ran-nothing cannot explain the outcome failed'])
})
