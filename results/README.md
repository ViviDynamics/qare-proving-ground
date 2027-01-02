# Results

How QARE runs scored against the [scenarios](../scenarios/README.md), one
page per qare release: each criterion's expected and actual outcome side by
side, with the run and the pull request it came from. A mismatch is a finding
about qare, filed as a qare issue.

The [Score workflow](https://github.com/ViviDynamics/qare-proving-ground/actions/workflows/score.yml)
writes a page for every qare release (`<release>.md`, with the same scores
as data in `<release>.json`) and adds its row to the table below.

qare's release gate reads `<release>.json` from this repository's main, with
its own workflow token, on its own schedule
([qare's docs/pipeline.md](https://github.com/ViviDynamics/qare/blob/main/docs/pipeline.md#releases-and-the-gate)).
A release becomes qare's latest only once its score covers every scenario in
[scenarios/](../scenarios/) and lists no false proven in any run, or the owner
overrides a false proven by naming its scenario. Nothing here writes to qare,
and nothing of qare's writes here.

<!-- scoreboard:start -->
| Release | Criteria right | Wrong | Undecided | False proven | Verdicts right | Proven or failed | Regressions caught | Runs each | Split |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [2027.1.1](2027.1.1.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 0 of 21 |
| [2026.12.84](2026.12.84.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 0 of 21 |
| [2026.12.80](2026.12.80.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 1 of 21 |
| [2026.12.79](2026.12.79.md) | 20 of 21 | 1 | 0 | 0 | 11 of 12 | 17 of 21 | 1 of 1 | 3 | 2 of 21 |
| [2026.12.78](2026.12.78.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 5 of 21 |
| [2026.12.77](2026.12.77.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 0 of 21 |
| [2026.12.76](2026.12.76.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 1 of 21 |
| [2026.12.75](2026.12.75.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 1 of 21 |
| [2026.12.73](2026.12.73.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 2 of 21 |
| [2026.12.71](2026.12.71.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 0 of 21 |
| [2026.12.69](2026.12.69.md) | 17 of 21 | 4 | 0 | 0 | 10 of 12 | 14 of 21 | 0 of 1 | 3 | 6 of 21 |
| [2026.12.67](2026.12.67.md) | 19 of 21 | 2 | 0 | 0 | 11 of 12 | 18 of 21 | 1 of 1 | 3 | 6 of 21 |
| [2026.12.66](2026.12.66.md) | 19 of 21 | 2 | 0 | 0 | 11 of 12 | 16 of 21 | 1 of 1 | 3 | 8 of 21 |
| [2026.12.64](2026.12.64.md) | 20 of 21 | 1 | 0 | 0 | 11 of 12 | 17 of 21 | 1 of 1 | 3 | 5 of 21 |
| [2026.12.59](2026.12.59.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 3 of 21 |
| [2026.12.55](2026.12.55.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 1 of 21 |
| [2026.12.53](2026.12.53.md) | 20 of 21 | 1 | 0 | 0 | 11 of 12 | 17 of 21 | 1 of 1 | 3 | 3 of 21 |
| [2026.12.52](2026.12.52.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 0 of 21 |
| [2026.12.49](2026.12.49.md) | 20 of 21 | 1 | 0 | 0 | 11 of 12 | 17 of 21 | 1 of 1 | 3 | 1 of 21 |
| [2026.12.47](2026.12.47.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 1 of 21 |
| [2026.12.38](2026.12.38.md) | 21 of 21 | 0 | 0 | 0 | 12 of 12 | 18 of 21 | 1 of 1 | 3 | 0 of 21 |
| [2026.12.36](2026.12.36.md) | 1 of 1 | 0 | 0 | 0 | 1 of 1 | 1 of 1 | 0 of 0 | 3 | 1 of 1 |
| [2026.12.34](2026.12.34.md) | 1 of 1 | 0 | 0 | 0 | 1 of 1 | 1 of 1 | 0 of 0 | 3 | 0 of 1 |
| [2026.12.33](2026.12.33.md) | 6 of 7 | 1 | 0 | 0 | 3 of 4 | 5 of 7 | 0 of 0 | 3 | 1 of 7 |
| [2026.12.28](2026.12.28.md) | 14 of 14 | 0 | 0 | 0 | 8 of 8 | 12 of 14 | 1 of 1 | 3 | 1 of 14 |
| [2026.12.24](2026.12.24.md) | 12 of 14 | 2 | 0 | 0 | 7 of 8 | 10 of 14 | 1 of 1 | 3 | 0 of 14 |
| [2026.12.22](2026.12.22.md) | 1 of 2 | 1 | 0 | 0 | 1 of 1 | 0 of 2 | 0 of 0 | 1 | not measured |
| [2026.12.21](2026.12.21.md) | 9 of 12 | 3 | 0 | 0 | 5 of 7 | 7 of 12 | 1 of 1 | 1 | not measured |
| [2026.12.16](2026.12.16.md) | 7 of 12 | 5 | 0 | 0 | 5 of 7 | 6 of 12 | 1 of 1 | 1 | not measured |
| [2026.12.15](2026.12.15.md) | 7 of 12 | 5 | 0 | 0 | 5 of 7 | 6 of 12 | 1 of 1 | 1 | not measured |
| [2026.12.12](2026.12.12.md) | 7 of 12 | 5 | 0 | 1 | 5 of 7 | 8 of 12 | 0 of 1 | 1 | not measured |
<!-- scoreboard:end -->

2026.12.12 was scored by hand, before the scorer existed. "Runs each" is how
many times each scenario ran: a row with 1 is a single run per scenario, from
before repeats, so nothing could split. With more, every count but "False
proven" is a majority of a scenario's runs, while "False proven" counts
answers run by run, so one false proven in any run shows. "Split" is how
many criteria scored differently between a scenario's runs.

## How a release is scored

For each qare release, the workflow runs every scenario through the full
pull request pipeline three times by default (the `repeats` input, 1 to 5),
at most two QARE runs at once by default so the runs stay inside the model
endpoint's capacity. One run per release let a single lucky or unlucky
planner answer move the score; three show how steady each answer is.

1. It recreates the scenario's branch from main and its patch
   (`scripts/scenarios/branch.js`), with `.github/workflows/qare.yml` pinned to
   the release under test, in `uses:` and in `qare-ref`.
2. It opens the scenario's issue, or reopens and refreshes it, with the
   criteria in the body, and opens the scenario's pull request, or refreshes
   the open one, closing that issue.
3. It waits for the QARE run on that head and reads what the run left: the
   judged result and the metrics (the `judge-artifacts` artifact), the plan
   (`plan.json`), the hosts the comment names and any stub issue filed.
   A run that ended with no verdict at all (a registry that refused a pull, a
   lost runner) has its failed jobs run once more first.
4. For each further repeat it pushes the same tree to the scenario branch
   again as a new commit (its message carries `Score-Run: <n> of <N>`), so
   the open pull request starts a fresh QARE run, and reads that one too. A
   scenario's runs go one after another, all from the same main commit, each
   with a scorer's token minted just before it (an App token lasts an hour).
5. It closes the pull request unmerged and the issue, and scores the runs.

Each criterion scores, in each run:

| Score | When |
| --- | --- |
| right | The outcome is the one expected, and so is the reason class where the scenario names one |
| wrong | Another outcome, or the right outcome for the wrong reason (a failure not marked a regression, say) |
| undecided | The run left no judged result, or the result does not list the criterion |

A criterion and a verdict then score by the majority of the scenario's runs:
right when more than half the runs were right, undecided when more than half
left no answer, and wrong otherwise. The page gives each criterion's runs
right (2/3, say), each run's answer where they differ, the answers right run
by run, and the criteria whose runs split. A false proven is never outvoted:
a criterion that came out proven wrongly in any run is listed under false
proven with the number of runs that did, and the table counts every such
answer.

A refused run may list no criterion at all; that counts as unverified, as
[scenarios/README.md](../scenarios/README.md) says. The reason classes the
result states outright are read from its fields: `regression` from the
criterion's `regression`, `unplannable` from the plan, `undeclared-host` from a
refused verdict with an undeclared host. `thin-evidence`, `environment` and
`ran-nothing` (a reason that says "the check ran nothing") are read from the
reason's words, and the page says so.

Two run-level reports are read from more than the judged result. `absent`
downloads every artifact the run uploaded except `qa-profile`, the profile's
own files as the repository publishes them, and reads every file as bytes,
with the pull request comments posted since the run began: the text must be
in none of them. `ran-nothing` reads the run's execute job, which must end
green, and its annotations, one of which must be a warning naming the
criterion; the run job's token has `checks: read` for that. A check kind that differs
from the one a scenario names is noted, not scored.

A page lists every false proven first: a criterion that came out proven when
a correct run does not prove it. It then gives the proven-or-failed rate (the
share of criteria that ended decided rather than unverified, in most runs),
the planted regressions caught (marked as a regression in most runs), the run-level reports seen, the
criteria whose answer changed since the release before, and per scenario the
wall time of its QARE runs and the model tokens their plans and judges spent,
added up.

## Running it

Once a day (06:23 UTC) the workflow reads qare's newest public release (the
highest release tag published, not GitHub's latest release, which qare marks
only once the gate clears it) and scores it on every scenario when no score of
every scenario exists for it yet and no score of it is waiting to merge. A
score of a few scenarios, from a manual run, does not count: the gate needs
every one. The newest release is scored within a day (plus the half hour or so
the runs take); releases cut in between are skipped, to spare the shared
model endpoint. Nothing from qare reaches into this repository. Started by hand, it scores the release named, the newest when
left empty, again if it was scored before.

The workflow's writes (scenario branches, which change `qare.yml`, their pull
requests and issues, and the score's pull request) use a token minted from a
GitHub App installed on this repository alone, with Contents, Issues, Pull
requests and Workflows read and write. Its id and private key are the
`QARE_SCORER_APP_ID` and `QARE_SCORER_APP_PRIVATE_KEY` secrets; without them
the workflow scores nothing and says so in its summary.

By hand, with a token that can push workflow files:

```sh
export GH_TOKEN=...   # reads, and writes when SCORER_TOKEN is unset
node scripts/score/cli.js all --release 2026.12.13 --concurrency 2 --repeats 3 --out-dir records
node scripts/score/cli.js render --release 2026.12.13 --records records --repeats 3
```
