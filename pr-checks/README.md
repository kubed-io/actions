# PR Checks

What a pull request's checks found, for an agent, written into its scratch directory
before it runs. Reads only.

| File | What is in it |
|---|---|
| `security.md` | Code scanning alerts open on the PR: new in this PR first, then those already on the base in files the PR changes, each with the thread the scanner opened on it; threads left open on alerts that are fixed or dismissed; whether a scan of the head is still running. With nothing to list it says which: code scanning is off for the repository, no scan of the pull request yet, or no result and scanning may be off |
| `checks.md` | The failure and warning annotations of every finished check on the head, except the scanner's own (those are `security.md`) |

An alert keeps its own state: it is open until a scan stops finding it (fixed) or a human
dismisses it. The agent fixes the code, or declines with evidence on the alert's thread,
and resolves the thread through issue-agent's `threads`. It never dismisses.

```yaml
- uses: kubed-io/actions/pr-checks@main
  with:
    number: ${{ needs.route.outputs.number }}
```

The job's token needs `pull-requests: read`, `checks: read` and `security-events: read`.

| Input | Default | |
|---|---|---|
| `github_token` | `github.token` | |
| `number` | | The pull request |
| `scratch_dir` | `.issue` | issue-agent's scratch dir |
| `scans` | `CodeQL,Workflow Audit` | The scanning jobs' names, to tell a scan still running |

Outputs: `new_alerts` (alerts the PR brings that the base does not have), `pending`.

## Report

`pr-checks/report` is the other end: the checks workflow's last job, after every check. It
reads every check run on the head, not only this run's, and writes what failed to `report.md`
and `report.json`: for each failed run its conclusion, link and title, its first failure and
warning annotations, and for a job the step that failed and the end of its log, up to its last
error, without timestamps or colour codes. The runs that passed or still run (this job among
them) are counted, and every cut is named. It puts the report in the step summary and uploads it
as the `checks-report` artifact. The code agent downloads it from the run a `ci` dispatch names;
review-route skips a run that has none.

```yaml
checks:
  needs: [test, lint]
  # a draft's or a label's run ran no checks: no job, no artifact
  if: always() && !github.event.pull_request.draft
  permissions:
    actions: read
    checks: read
  steps:
  - uses: kubed-io/actions/pr-checks/report@main
```

| Input | Default | |
|---|---|---|
| `github_token` | `github.token` | Reads check runs and annotations (`checks: read`), job logs (`actions: read`), and the pull request when given `number` (`pull-requests: read`) |
| `number` | | The pull request whose head to read |
| `sha` | the event's PR head, else the run's commit | The commit to read; give it or `number`, not both |
| `artifact` | `checks-report` | |
| `retention_days` | `14` | |

Output: `failed`, how many check runs failed on the head.

`report.json` holds `repo`, `number` (0 when not asked by one), `sha`, `failed`, `passed`,
`pending` and `truncated`. Each entry of `failed` has `name`, `conclusion`, `app`, `url`,
`title`, `annotations` (`path`, `line`, `level`, `title`, `message`, `details`), `step`, `log`
and `note`, which says why an entry has no annotations or no log, as for a check run that is no
job. At most 10 failed runs, 5 annotations each and the last 30 lines of a log are kept.

`pr-checks/rerun` re-runs a checks run's failed jobs, each at most `max_attempts` times in all
(default 2), for a failure judged not the change's own: a flaky test, an outage. An attempt in
which only other jobs ran, such as one a label started, doesn't count. Give it the
run as `run_id`, or a branch as `ref` to re-run every failed run on its head. A run past the
limit, or one that didn't fail, is left alone, and the output `rerun` says whether any ran.

```yaml
  - uses: kubed-io/actions/pr-checks/rerun@main
    with:
      github_token: ${{ steps.app.outputs.token }}   # actions: write, contents: read
      ref: ${{ needs.route.outputs.head }}
```

## Conflict markers

`pr-checks/markers` fails when a file of the checkout, or of a submodule at the commit the checkout
pins, holds the conflict markers of a merge nobody settled. Each is an error annotation with its file
and line, so the agent that is sent the red check knows where to look. [pr-update](../pr-update/)
leaves such markers in the wiki where both sides changed one passage, and to git that branch is
merged.

A submodule that is not checked out is fetched, one commit deep. One that cannot be fetched fails
the step too.

```yaml
- uses: actions/checkout@v7
- uses: kubed-io/actions/pr-checks/markers@main
```

It takes no inputs and needs only `contents: read`.
