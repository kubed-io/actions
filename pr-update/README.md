# PR Update

Brings every open PR on a branch up to date after a merge into it. Each agent PR moves the
`docs` pointer (the wiki) to its own wiki commit and adds lines under the changelog's
`## [Unreleased]`, so once one merges the others conflict there. Each PR's wiki commits
are on the wiki branch named after it (git/commit), not the wiki's master, so the pointer
conflict resolves to a merge of the two sides made on that branch (cluster spec 2026-11-12,
R-L9; the wiki branches 2026-11-13).

For every open PR whose base is `base` and whose head is in this repository:

| Step | Result |
|---|---|
| The head starts with a `skip` prefix | `skipped: a <prefix> branch keeps itself up to date` |
| The base is already in the head | `current` |
| The base changed a workflow file, which the App may not write | `needs a person: <paths>`; an agent's PR is told once, by a comment, ` (asked)` |
| GitHub's update-branch, from the head it was at, takes | `updated` |
| Else the base is merged into the head in the checkout, and resolves | `merged`, or `merged & resolved: pointer, changelog` |
| It resolves, but the wiki merge left markers in a passage both sides changed | `merged & resolved: pointer (wiki conflicts: <files>)`; ` (dispatched)` when the head is an agent's |
| A conflict it does not resolve | `needs its agent: <paths>`, the merge aborted; ` (dispatched)` when the head is an agent's |
| The branch moved before the update (the agent committed) | `moved during the update; next merge retries` |
| Anything else that went wrong for that PR | `failed: <why>` |

A head that starts with one of `skip`'s prefixes, `renovate/` and `dependabot/` by default, is
left alone: nothing is merged into it, labelled or dispatched. Those bots rebase their own
branches, and Renovate treats a branch with anyone else's commit as edited. `skip: ''` updates
them like any other.

What the merge resolves:

- **A submodule pointer** both sides moved: its remote (`.gitmodules`' url, at its
  `branch` or the remote's default) is fetched into the repository, and when its head holds
  both sides' commits the pointer moves to that head. Otherwise the two sides' commits are
  merged (`merge-tree`), the merge is pushed, never forced, to the PR's own wiki branch, and
  the pointer moves to it. Never to the wiki's master or the base's wiki branch. Changes to
  different passages merge as git merges them. A passage both sides changed keeps both, in
  standard conflict markers labelled `wiki/<head>` (the PR's) and `wiki/<base>`; that merge
  is pushed only when nothing else conflicts, so the code merge completes, and the PR's agent
  is sent the dispatch with the files under the submodule's path as `paths` and
  `wiki` (quick-mcp #41: `-X ours` would have dropped the base's side). The merge's dates are
  its parents', so a retry makes the same commit. A generated page both changed may then be
  stale, which the PR's checks catch for its agent. Any other wiki conflict (a file deleted
  on one side, a binary), a wiki merge beside another conflict, or a refused push leaves the
  pointer conflicted.
- **The changelog**: each conflict hunk becomes the base's lines, then the PR's, a PR line
  identical to one of the base's kept once. Nothing outside the hunks changes.

Any other conflicted path is the PR's agent's. When the head starts with `prefix`
(`issue-` by default; empty turns it off), a dispatch says so (see [What an agent's PR is
sent](#what-an-agents-pr-is-sent)). The merge commit is made through the API with the App's
token, its message saying what was resolved: GitHub signs it, so a ruleset that wants
changes attributed asks no extra approval, and the PR's workflows run on it. The merged
tree is rebuilt on the head's there, sending only the blobs the base lacks. The branch
moves to it, never forced. The summary is
a table of every PR and its result, and `results` the same as JSON. Only a setup error (no
token, no checkout) fails the step.

```yaml
on:
  push:
    branches: [main]

jobs:
  pr-update:
    runs-on: ubuntu-26.04
    permissions:
      contents: read
    steps:

    - uses: actions/checkout@v7
      with:
        fetch-depth: 0
        persist-credentials: false

    - uses: kubed-io/actions/pr-update@main
      with:
        client-id: ${{ vars.GH_CLIENT_ID }}
        private-key: ${{ secrets.GH_APP_KEY }}
```

The job's token needs only to check out: the step mints the App's token with
`contents: write` and `pull-requests: write`, and authenticates git with it alone. The
checkout needs no submodules, as the pointer's remote is fetched by url. Give it
`fetch-depth: 0`; a shallow one is unshallowed the first time a PR needs the merge. The
step leaves the checkout where it found it.

When both the base and the PR changed the changelog, GitHub's update-branch is skipped and the
merge is made in the checkout, where the changelog is rebuilt from both sides' own texts: the
base's file as it is, its released sections untouched, with its `[Unreleased]` holding its own
entries and then each entry the PR's `[Unreleased]` has that the base's text lacks, under its
own subsection (Keep a Changelog's order). A merge alone has no notion of `[Unreleased]` rolled
into a version: after a release it left a PR's entries under the new version heading, rewriting
released notes (quick-mcp #55, #56). Either side without an `[Unreleased]` falls back to the
union of conflict hunks.

## What an agent's PR is sent

At most one `repository_dispatch` a run, for a PR whose head starts with `prefix`, and none for
one that was current or was brought up to date. `event-type` says who hears it:

- **`agent-code`**, the default, is the old flow's: `{pull_request, reason: conflict, base, paths}`,
  which pr-route makes a code turn that names the base and the paths. It is sent for a conflict
  alone, as pr-route makes a turn of any reason.
- **`branch-update`** starts no workflow. It reaches a listener only as the webhook of an App
  subscribed to `repository_dispatch`: `{pull_request, branch, base, base_sha, head_sha, state,
  paths}`. Without that subscription, the conflict label says what a conflict is.

| `state` | Means | `paths` |
|---|---|---|
| `behind` | A turn is running on it, so nothing was merged: the turn brings the base in itself | empty |
| `conflict` | No turn is running, and the merge needs an agent | the conflicted files |
| `workflows` | The base changed workflow files, so a person must merge, whether a turn is running or not | those files |

`paths` is one string, comma-separated. With `wiki` beside it, in either event, the merge is
done and those files hold conflict markers, to be settled by editing them, the wiki and the pin
then committed together; `head_sha` is then that merge.

## The conflict label

With `label` set, `conflict` say (off by default), a PR whose head starts with `prefix` wears it
while its base does not merge into it, so a listener hears of it as `pull_request.labeled` and
`pull_request.unlabeled`, the base being the event's `pull_request.base.ref`.

| The row says | The label |
|---|---|
| `needs its agent` | added, and created first where the repository lacks it |
| `current`, `updated`, `merged` | removed |
| `needs a person`, with no live turn | added where GitHub says that the PR conflicts, removed where it says that it does not |
| anything else (a live turn, a moved branch, a failure) | left as it is |

The label says only that the PR conflicts. Whether its agent may settle that, or the base changed
workflow files too, is the listener's to look up.

A conflict under a live turn is not seen, as nothing is merged then; the next run finds it.
A wiki merge that left markers is `merged`, so it is not labelled. What tells its agent is the red
check of [pr-checks/markers](../pr-checks/#conflict-markers), so run that on every pull request.
The token's `pull-requests: write` is enough, to create the label too. A failure to label is a warning, not
the PR's result. A workflow on `pull_request`'s `labeled` or `unlabeled` runs for these.

## Live turns

A PR with a live agent turn is never merged into. A turn's job checks the branch out and
commits from that checkout, so a merge under it would move the branch, and the commit would be
refused rather than overwrite (selenium-flow #215 lost a task so). The step reads the
repository's in-progress runs and their jobs. A turn's thread, `<n>`, is the PR's number or the
issue its `issue-<n>` branch is for, and is read from either form:

- a dispatched run titled `agent <repo>/<agent>-<n> turn <id> · <line>` (`agent.yml`);
- a job whose name ends `#<n>`, in a run whose name holds `Agent` (the old flow).

A job in progress defers that PR: its row says `deferred: a live turn (run <id>)`. A turn still
waiting in its line does not: it has no checkout yet, so the merge is safe now and the turn
starts from it. The step's own run is never one. In the old flow, agent-pr.yml's last job, *Up to
Date After the Turn*, then runs the step with `pull-request` once the turn is over, whether it
committed or not. With `branch-update` the turn is told, and nothing here runs again until the
next push to the base. Runs that can't be read defer nothing, with a warning.

n8n trusts the App's pushes like the agent's own landing commit: one into a live turn is
delivered to it, one on a draft in its code stage with no live turn dispatches a next-task
turn.

## Workflow files

A base that changed a workflow file is a person's merge: the App's token has no `workflows`
permission, so neither update-branch nor the merge here can bring it in (quick-mcp #32). When
the head starts with `prefix`, the PR gets one comment saying a person must merge the base in,
found again by its marker (the base, each path and its blob), so a later run does not post it
twice. Under a live turn there is no comment, as that merge would move the branch under it.
Nothing retries it, and only `branch-update` dispatches it.

## Families

A family's branch (`issue-<P>`) that the run moved, its PR to main updated or merged, is then
a base too: its sub-issues' PRs are brought up to date the same way, their rows naming it as
`base` and the summary a table for it. Each base is updated once a run, so a cycle stops.

Each agent-flow repository's wiki.yml also runs it on every push to a family's branch, with
that branch as the base, so a commit made straight to `issue-<P>` brings its sub-issues' PRs
along. agent-issue.yml also runs this step on a family's branch after a
sub-issue's change merges into it (n8n's `sub-issue-closed` wake-up) and after the parent's
turn commits there, as its hand-off does after opening a sub-issue's PR into it.

## Inputs and outputs

| Input | Default | |
|---|---|---|
| `token` | | An App installation token, in place of the next two, with `contents: write`, `pull-requests: write` and `actions: read` |
| `client-id` | | The App's client id |
| `private-key` | | The App's private key |
| `base` | `github.ref_name` | The branch whose PRs are updated |
| `changelog` | `CHANGELOG.md` | The changelog whose hunks are unioned |
| `pull-request` | | One PR to bring up to date, its base read from it, in place of every PR on `base` |
| `prefix` | `issue-` | The head prefix of the agents' PRs; empty dispatches nothing |
| `skip` | `renovate/,dependabot/` | Head prefixes, comma-separated, of PRs left alone; empty skips none |
| `event-type` | `agent-code` | The dispatch an agent's PR is sent: `agent-code` or `branch-update` |
| `label` | | The label of an agent's PR in conflict, such as `conflict`; empty labels nothing |

| Output | |
|---|---|
| `results` | JSON list of `{number, branch, result}`, and `base` on a followed family branch's rows |
