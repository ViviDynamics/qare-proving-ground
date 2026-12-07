# qare-proving-ground

Known-answer scenarios that run [qare](https://github.com/ViviDynamics/qare)'s
full pull request pipeline against an app built to be tested.

Every pull request here that closes an issue with acceptance criteria gets a
real QARE run: the app boots from compose with its egress contained, the
criteria are planned, checked at the head and at the base, judged, and
reported in a pull request comment, the run summary and the "QARE verdict"
check. Because the app and its behaviour are known, so is the right verdict
for each criterion, which is what lets a run be scored.

## The app: Taskboard

A small task tracker with every part a real product has and qare has to
handle:

| Part | Where |
| --- | --- |
| Web pages behind a password sign-in | `src/app.js`: `/signin`, `/tasks`, `/tasks/new`, `/tasks/<id>`, `/exports`, `/account` |
| A JSON API with bearer tokens | `src/app.js`: `/api/me`, `/api/tasks`, `/api/tasks/<id>`, `/api/exports` |
| A background job | `src/jobs.js`, run by `src/worker.js`: an export writes the user's tasks as CSV to object storage and mails a link |
| Outgoing mail | `src/mail.js`: plain SMTP to `smtp.mailer.test` |
| Object storage | `src/storage.js`: the S3 API with Signature Version 4, at `objects.storage.test` |
| A CLI | `bin/taskboard.js`: `seed`, `user:add`, `tasks:list`, `tasks:add`, `jobs:run`, `stats` |
| Tests | `test/*.test.js`, node's own test runner, with an SMTP catcher and an S3 server in process |

It runs on Node 24 and uses nothing but node's standard library (SQLite
included), so there is nothing to install.

```sh
npm test                                  # the whole suite
node --test --test-reporter=junit test/api.test.js   # one file, as JUnit
```

## The QA stack

`compose.qa.yaml` is what qare boots: `web`, `worker`, and two stubs standing
in for the vendors, `mailpit` (mail) and `objects` (`rclone serve s3`). The app
dials each vendor by its own host name; during a run qare's resolver answers
the hosts `.qa/config.yml` declares as stubs and refuses any other. The default
network holds `198.18.93.0/24`.

To run the stack yourself, add `compose.local.yaml`, which lets docker's DNS
answer the vendor names:

```sh
docker compose -f compose.qa.yaml -f compose.local.yaml up -d --build --wait
docker compose -f compose.qa.yaml -f compose.local.yaml exec -T web node bin/taskboard.js seed
scripts/smoke.sh http://localhost:3000
```

Sign in as `owner@taskboard.test` with `owner-password-1`. `.qa/QA.md` lists
every page, label, seeded record and API answer.

## The QA profile

| File | What it holds |
| --- | --- |
| `.qa/config.yml` | The compose boot, health, seed and login; both stubs; the `web` flavour with `explore: base`; `base: { criteria: all }`; the mail source; the suites (`unit`, filtered to one test file with a JUnit report, and `all`); the `shellcheck` command, which runs in the command cell and declares `notRunExit: 77` for when shellcheck is not there |
| `.qa/QA.md` | What the planner is told about the app: its pages and their exact labels, the seeded users and tasks, the mail, the API |
| `.qa/fixtures/users.yml` | The QA users the seed plants |
| `.qa/stubs/README.md` | What each stub stands in for |

## Workflows

| Workflow | Runs on | What it does |
| --- | --- | --- |
| `qare.yml` | pull requests from this repository, manual runs | Calls `ViviDynamics/qare/.github/workflows/pipeline.yml` at a pinned release, on GitHub-hosted runners |
| `ci.yml` | pushes to main, pull requests | The test suite, the scenarios validated and their patches applied, and the QA stack booted, seeded and smoke-tested outside qare |
| `disclosure-guard.yml` | every push and pull request | Blocks infrastructure detail and private terms from this public repository |
| `field-scenario.yml` | field scenario pull requests and their reviews | Sets the commit status "owner approval": pending until a repository admin approves the head |
| `score.yml` | daily at 06:23 UTC, when qare's newest published release has no score of every scenario yet; manual runs naming a release | Runs every scenario on the release three times, at most two QARE runs at once, scores each criterion by the majority of its runs, and lands the score in [results/](results/) |

## Scenarios

A scenario is an issue with criteria, a change to the app, and the outcome a
correct QARE run gives each criterion: `scenarios/<name>/scenario.yml` and
`scenarios/<name>/change.patch`. `node scripts/scenarios/cli.js` validates
them and recreates each scenario's branch from main.
[scenarios/README.md](scenarios/README.md) describes the format and lists
the scenarios; [results/](results/) records how runs scored against them.

## The scoreboard

Every qare release is scored against the scenarios by `score.yml`:
[results/](results/README.md) holds a page per release, each criterion's
expected and actual outcome with false proven first, how many of a
scenario's three runs got each criterion right, and the running table.
qare's release gate reads that score: a release becomes qare's latest only
once it is scored on every scenario with no false proven in any run, or the
owner overrides a false proven by naming its scenario
([qare's docs/pipeline.md](https://github.com/ViviDynamics/qare/blob/main/docs/pipeline.md#releases-and-the-gate)).

## Field scenarios

Failures QARE showed on private repositories become scenarios here only as
their generic pattern, through a pull request the owner approves and merges.
[scenarios/README.md](scenarios/README.md#field-scenarios) describes the
route.

## The release gate

qare publishes a release as its latest only once this repository's score of
it covers every scenario with no false proven in any run, or the owner
overrides a false proven by naming its scenario. qare reads the score from
here; see the [proving-ground epic](https://github.com/ViviDynamics/qare/issues/484)
and [qare's docs/pipeline.md](https://github.com/ViviDynamics/qare/blob/main/docs/pipeline.md#releases-and-the-gate).
Everything here is generic: no private model, host, repository or business
detail belongs in this repository, and the disclosure guard holds it to that.
