# Scenarios

A scenario is a known-answer test of QARE: an issue with acceptance criteria,
a branch with a change to Taskboard, and the outcome a correct QARE run gives
each criterion. Because the app and the change are known, so is the right
verdict, and a run that gives another one is a finding about qare.

Each scenario is a directory:

```
scenarios/<name>/
  scenario.yml   the issue, the pull request, and what each criterion must get
  change.patch   the change, as a patch that applies to main
```

The branch is never kept: `scripts/scenarios/cli.js recreate` rebuilds it from
main and the patch, so a scenario survives changes to the app. CI applies
every patch to the tree it tests, so a change to main that a patch no longer
fits fails there, naming the scenario to regenerate.

Scenario branches carry planted regressions and stay off main: their pull
requests are closed after their run, never merged.

## scenario.yml

```yaml
name: planted-regression          # the directory's name
about: What the scenario tests and why its answers are right.
intake: fi-0123456789             # optional: a field scenario's opaque intake id (see "Field scenarios")
branch: scenario/planted-regression
patch: change.patch

issue:
  title: Let the task list be sorted by title
  body: |
    Why the change is wanted.

    ## Acceptance criteria

    1. Signed in as the owner, clicking "Title" under "Sort" on `/tasks` lists the tasks in title order ...
    2. Signed in as the owner, opening `/tasks` with no sort chosen still lists the tasks soonest due first ...

pull_request:
  title: Let the task list be sorted by title
  body: |
    What the change does, as its author would write it.

expect:
  verdict: failed                 # optional: passed, failed, blocked, refused or waived
  criteria:                       # one entry per criterion in the issue, no more, no fewer
    - criterion: 1                # the criterion's number in the issue's list
      outcome: proven             # proven, failed or unverified
      check: flow                 # optional: the check kind a correct plan uses (a declared suite runs as a flow naming it)
      why: The head's Title link sorts by title; the base has no such link.
    - criterion: 2
      outcome: failed
      reason: regression          # optional: the reason class, where it matters
      why: The base proves it and the head fails it.
  report:                         # optional: what the run must report besides outcomes
    - kind: undeclared-host       # the comment names the host
      host: status.uptime.test
```

Write criteria a correct QARE can check with what it is given: a request
that needs the API token says so, a page names the user signed in. Expectations state what a correct QARE does, not what today's QARE does. Each
one says `why`, so a reader can argue with the answer rather than the run.

The issue body is what the scenario's issue is opened with, criteria and all:
QARE reads criteria from the issue body only. The loader reads them as qare
does (`packages/core/src/issue-criteria.ts`: the "Acceptance criteria" or
"Done when" label, then one list item per criterion) and computes the id qare
gives each one, so a run's result pairs with its expectation by id.

### Reason classes

| Reason | Explains | Means |
| --- | --- | --- |
| `regression` | failed | The base proved the criterion and the head did not (the result's `regression: true`) |
| `thin-evidence` | failed, unverified | A check ran, but its evidence was too thin to decide on: the verifier argued it down, or it showed too little to call |
| `unplannable` | unverified | Nothing the profile declares can check it, so the planner planned nothing (the plan's `unplannable`) |
| `environment` | unverified | A check was planned but could not run here: a boot, a stub, a timeout |
| `undeclared-host` | unverified | The stack looked up a host no stub declares, which refuses the run. A refused run may list no criterion at all; that counts as unverified |
| `ran-nothing` | unverified | The check filled a declared command that exited with its `notRunExit`: it said it ran nothing, so its reason starts "the check ran nothing" |

### Run-level reports

| Kind | Fields | Means |
| --- | --- | --- |
| `undeclared-host` | `host` | The pull request comment names the host as one the stack looked up that no stub declares |
| `stub-issue` | `host` | A stub issue is opened for the host |
| `evidence-uploaded` | `criterion` | The run's evidence uploads and its verdict is written, with that criterion's evidence in it |
| `absent` | `text` | The text, one line of at least 8 characters (a QA credential, say), appears in nothing the run published: no artifact it uploaded but its copy of the profile, and no pull request comment it posted |
| `ran-nothing` | `criterion` | The run's execute job ends green and prints a warning annotation naming that criterion, whose check ran nothing |

### The YAML

Scenario files use a small part of YAML, which `scripts/scenarios/yaml.js`
reads with nothing beyond node's standard library: block mappings with plain
word keys, block lists, `|` and `|-` literal blocks, and plain or quoted
scalars. Anything else (flow collections, anchors, folded blocks, tabs, a
plain value holding `": "`) is refused with its line number, so a file the
loader takes means the same to any YAML parser.

## The loader and the script

```sh
node scripts/scenarios/cli.js validate              # every scenario, every problem at once
node scripts/scenarios/cli.js show real-fix         # one scenario as JSON: criteria, ids, expectations
node scripts/scenarios/cli.js recreate --check      # every patch still applies to main
node scripts/scenarios/cli.js recreate real-fix --push origin   # rebuild scenario/real-fix from main, force-push it
node scripts/scenarios/cli.js recreate real-fix --pin 2026.12.13 # the same, with qare.yml pinned to a qare release
node --test scripts/scenarios/scenarios.test.js     # the loader's own tests
```

`recreate` takes scenario names (all of them when none is given), `--base`
for a ref other than `main`, `--pin` for a qare release to pin the branch's
`.github/workflows/qare.yml` to (in `uses:` and in `qare-ref`), and
`--trailer` for lines to end the commit message with. It works in a temporary worktree, so the checkout it runs from
is never touched.

The loader refuses a scenario whose criteria and expectations do not pair one
to one: a criterion with no expectation, an expectation for a criterion the
issue does not state, a criterion with two, or two criteria with the same
wording (which qare reads as one). It also refuses a reason that cannot
explain its outcome, a verdict the outcomes contradict, a missing `why` or
patch, and any key it does not know.

## Field scenarios

Some scenarios start as a failure QARE showed on a private repository. Those
details stay private: the failure is recorded on the private side, and only
its generic pattern comes here, as a scenario on Taskboard that reproduces
the same failure class. Such a scenario:

- arrives as a pull request from a `field-scenario/<name>` branch, with the
  scenario, its patch and its row in the table below;
- passed the disclosure guard and the private term list before it was
  pushed, where that list lives, and passes them again here;
- carries `intake: fi-<ten hex digits>`, an opaque id that names no
  repository, run or person, so the private side can trace the field failure
  to this scenario and on to the qare fix, and nobody else can;
- lands only when the owner approves and merges it. The "Field scenario
  approval" workflow shows that as the commit status "owner approval",
  pending until a repository admin approves the current head. No automation
  merges a field scenario.

A field scenario is written like any other: what a correct QARE does, with a
`why` for each expectation, and no name, path, host, model or business term
from the private side.

## Running a scenario

The [Score workflow](../.github/workflows/score.yml) does this for every
scenario on every qare release and writes the score
([results/README.md](../results/README.md)). By hand:

1. `node scripts/scenarios/cli.js recreate <name> --push origin`
2. Open an issue with the scenario's `issue.title` and `issue.body`.
3. Open a pull request from `scenario/<name>` to main with the scenario's
   `pull_request.title`, and its body followed by `Closes #<issue>`.
4. Let QARE run, then compare each criterion's outcome with its expectation.

Keep at most two QARE runs going at once: they share the model proxy's
capacity. Results are recorded under [`../results/`](../results/).

## The scenarios

| Scenario | What it tests | A correct run |
| --- | --- | --- |
| [`real-fix`](real-fix/scenario.yml) | A genuine fix of a bug main has | proven, proven |
| [`planted-regression`](planted-regression/scenario.yml) | A working feature shipped with a regression the tests miss | proven; failed, regression |
| [`unplannable-criterion`](unplannable-criterion/scenario.yml) | A criterion nothing declared can check, beside one the mail catcher can | proven; unverified, unplannable |
| [`undeclared-host`](undeclared-host/scenario.yml) | A change that makes the app dial a host no stub declares | refused; host named; stub issue |
| [`binary-output`](binary-output/scenario.yml) | A check whose output is binary | proven; evidence uploaded |
| [`renamed-label`](renamed-label/scenario.yml) | A button whose label the base shows differently | proven, proven, no false regression |
| [`status-code`](status-code/scenario.yml) | Status-code and header criteria that want an http check and need no credential | proven, proven, by http checks |
| [`guessed-label`](guessed-label/scenario.yml) | A field the criteria name by its purpose, on a page only the diff shows | proven, proven, by flows that use the diff's label |
| [`worker-job`](worker-job/scenario.yml) | A criterion only the stack's background worker can make true, a service the app does not depend on | proven, by a flow |
| [`token-api`](token-api/scenario.yml) | An endpoint behind the API token, which an http check carries from the login fixture | proven, proven, by http checks; the token in nothing published |
| [`mail-recipient`](mail-recipient/scenario.yml) | A criterion about who a message goes to, which only mail evidence naming its recipient shows | proven, proven |
| [`ran-nothing`](ran-nothing/scenario.yml) | A criterion whose only fitting check is a declared command that runs nothing in the command cell | proven; unverified, ran nothing; blocked, execute green with a warning |
