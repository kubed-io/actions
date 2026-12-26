# Comment Actions

One thread comment for a whole job. `comment/start` posts "Working on it…" before anything
runs; the steps between add to the answer; `comment/end` writes it, once. On a pull request
with line comments, that one answer is a review instead, the comments under it: a step only
says what to post, and comment/end picks GitHub's API for it. Two issue-agent
turns and the end all answer in the one comment. A job that never reaches
`comment/end` ends with the failure note instead, keeping what the steps that finished said.

## Usage

```yaml
- id: comment
  uses: kubed-io/actions/comment/start@main
  with:
    github_token: ${{ steps.app.outputs.token }}

- id: plan
  uses: kubed-io/actions/issue-agent@main
  with:
    github_token: ${{ steps.app.outputs.token }}
    comment_id: ${{ steps.comment.outputs.comment_id }}
    session_key: plan-${{ github.event.issue.number }}
    scratch_cache: false

- id: code
  uses: kubed-io/actions/issue-agent@main
  with:
    github_token: ${{ steps.app.outputs.token }}
    comment_id: ${{ steps.plan.outputs.comment_id }}
    session_key: code-${{ github.event.issue.number }}
    scratch_cache: false

- id: commit
  continue-on-error: true
  uses: kubed-io/actions/git/commit@main
  with:
    token: ${{ steps.app.outputs.token }}
    branch: ${{ needs.route.outputs.head }}
    message: ${{ fromJSON(steps.code.outputs.output).commit_message }}

- uses: kubed-io/actions/comment/end@main
  with:
    github_token: ${{ steps.app.outputs.token }}
    append: ${{ steps.commit.outputs.summary }}
    comment_id: ${{ steps.code.outputs.comment_id }}
```

Two issue-agent runs share a scratchpad cache key, so the job keeps it once, around them:
see issue-agent's `scratch_cache`. Run `comment/start` only when something will answer: with
nothing to say, `comment/end` deletes the placeholder.

## comment/start

Posts issue-agent's placeholder, marked with this run (`<!-- issue-agent-placeholder
{"run_id": N} -->`), so it is found wherever n8n moves it. Its post step, at the end of the
job, writes the failure note when `comment/end` did not finish.

A runner that is lost runs no post step, and the spinner stays. So before it posts its own,
`comment/start` turns each placeholder on the thread whose run has completed into that note.
It reads those runs with `runs_token`, which needs `actions: read` in a private repository.

| Input | Default | Description |
|---|---|---|
| `github_token` | required | The App's, as issue-agent's |
| `runs_token` | `github_token` | Reads runs (`actions: read`), for a lost run's placeholder |
| `number` | the event's | The issue or PR |
| `prompt` | `""` | Quoted above "Working on it…" and the failure note, folded, with the link of each message it marks |
| `live` | `true` | Mark it with the run; `false` never moves |
| `run_url` | this run's | The run link on the comment |

Outputs: `comment_id`, `number`.

## comment/end

Writes the parts as one reply, a seen marker for each session that answered, and marks the
comment written, so `comment/start`'s post leaves it alone. With line comments beside the
parts, the reply is the body of one `COMMENT` review on their commit, with the comments
under it, and the placeholder is deleted. Comments off the diff are listed in the body; a
review GitHub refuses goes once more with every comment in the body, and refused again, the
answer is a plain comment that lists them.

The [open questions](../issue-agent/#open-questions) a turn has, then the
[boxes](../issue-agent/#boxes) it offers, come last in the answer, after `append` and any
listed line comments, whether it goes as the comment or as a review's body.

After the answer it keeps each turn's notes in the description and replies to the review threads the
turn answered. One that GitHub refuses is a warning, and the job goes on.

| Input | Default | Description |
|---|---|---|
| `github_token` | required | With comment/start's permissions. Mint it after the last turn: an App token lasts an hour |
| `number` | the event's | comment/start's |
| `comment_id` | comment/start's | The last issue-agent's, for a comment with no run marker |
| `append` | `""` | Markdown after the parts: a commit's `summary`, say |
| `review` | `""` | Line comments, as JSON: see below |
| `review_sha` | the PR's head | The commit they were made on: issue-agent's `reviewed_sha`, say |

Outputs: `comment_id`, empty when the answer went as a review or no step said anything;
`review_id`, the review the answer is the body of, when there were line comments.

### Line comments

A step leaves them beside its part (`comment/lib/parts.js`'s `addLines`), or the workflow hands
them to `review` from any task whose schema asks for them:

```yaml
- uses: kubed-io/actions/comment/end@main
  with:
    github_token: ${{ steps.app.outputs.token }}
    comment_id: ${{ steps.task.outputs.comment_id }}
    review: ${{ toJSON(fromJSON(steps.task.outputs.output || '{}').review) }}
    review_sha: ${{ steps.task.outputs.reviewed_sha }}
```

```json
{"comments": [{"path": "a.py", "line": 12, "start_line": 10, "body": "Name this.", "suggestion": "total = 0"}]}
```

`start_line` and `suggestion` are optional; a suggestion replaces the lines it is on. Lines are
the new side's.

- The token needs `pull-requests: write`, and with a `review_sha`, `contents: read` for the diff at
  that commit.
- Empty, `null` or no comments changes nothing, and reads no diff.
- `comment/end` splits them by the PR's diff at `review_sha`. On an issue, or when the diff
  cannot be read, they are all listed in the body.
- A step's and the input's go in one review when they are on the same commit. On two, the review
  is on the input's, and the step's are listed under their commit's name, never moved to lines
  that may hold other text. When none of the input's is on the diff, the step's keep the review.
- What is not JSON, or not a comment, is a warning, and the answer still goes out.

## comment/amend

Puts `note` on top of the answer `comment/end` already posted, comment or review, for what is
only known afterwards. The agent workflow gives it `git/commit`'s `summary` when the commit of
the turn's changes is refused.

| Input | Default | Description |
|---|---|---|
| `github_token` | required | comment/start's |
| `number` | the event's | comment/start's |
| `comment_id` | `""` | comment/end's `comment_id` |
| `review_id` | `""` | comment/end's `review_id`, when the answer went as a review |
| `note` | required | Markdown; nothing is done when empty. With no answer named, it is a comment of its own |

## Parts

A step adds to the answer by writing markdown to
`${RUNNER_TEMP}/issue-comment/<number>/parts/NN-<name>.md`, numbered by arrival
(`comment/lib/parts.js`'s `addPart`). `comment/end` joins them in name order with a blank
line between, then the run link. Beside them:

| File | Written by | Is |
|---|---|---|
| `comment.json` | comment/start | The first id, the number, the run link |
| `seen.json` | issue-agent | Each session's seen marker, one per key; the next turn of that session starts after it |
| `questions.md` | issue-agent (an output with `open_questions`) | The open questions, listed above the boxes. One list: a later turn's replaces it, with none too |
| `boxes.md` | issue-agent (an output with `boxes`) | The checkboxes that close the answer. One set: a later turn's replace it, with none too |
| `lines.json` | a step that splits its own | Line comments on one commit: `commit_id`, `inline` (on the diff), `outside` (off it) |
| `final.json` | comment/end | Written: start's post does nothing |

issue-agent writes its reply (header and text), with `comment_id`. The workflow adds anything
else with comment/end's `append`: a commit's `summary` of what did not land, say.

JavaScript actions on `node24`, no dependencies: only one can have a post step, and end shares
start's code.
