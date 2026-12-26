# Issue Agent (Claude)

A Claude Code agent in a GitHub issue or pull request, as a real Claude Code session.
Your new comments are the turn, in your words. The agent answers with:

- **a reply**, posted as a comment;
- **notes**, kept collapsed at the bottom of the description: what the next run, or the
  pull request after an issue, starts from;
- on a pull request, **line comments** and suggestions, when your `schema` asks for them,
  for [comment/end](../comment/#line-comments) to post as one review.

It does nothing else: no git, no workflow. Its structured response is its output, so the
steps after it decide what to commit (`git/commit`), branch (`git/branch`) or open
(`git/pr`). Open the session from `/claude` in VS Code and it reads as the chat it was.

## Usage

```yaml
- uses: actions/checkout@v7
  with:
    persist-credentials: false
- id: agent
  uses: kubed-io/actions/issue-agent@main
  with:
    github_token: ${{ steps.app.outputs.token }}
    agent: .claude/agents/plan.md
    schema: .github/plan.schema.json
    append_system_prompt: Plans go under docs/superpowers/plans/.
    header: "📄 [{{ output.plan_path }}]({{ link:output.plan_path }})"
    session_key: pr-${{ github.event.issue.number }}
- uses: kubed-io/actions/git/commit@main
  with:
    token: ${{ steps.app.outputs.token }}
    message: ${{ fromJSON(steps.agent.outputs.output).commit_message }}
```

The `agent` is a Claude Code agent file (frontmatter and body). It is loaded with
`--agents` from wherever the workflow put it, and its body replaces Claude Code's default
system prompt. Then the action's contract and `append_system_prompt` are appended.

On the claude runner, the agent can come from a plugin instead, and the `settings` turn it on
and name it (kubed-io/talent-show's `kubed-runner`). `settings` and `schema` are each a path or
inline JSON, the caller's to give; here the calling workflow's own inputs carry them:

```yaml
    settings: ${{ inputs.settings }}   # say, kubed-runner on and its agent kubed-runner:plan
    schema: ${{ inputs.schema }}
```

The plugin brings the agent's MCP servers, and each agent's `tools` list is what it may use.
Leave `--strict-mcp-config` out of `claude_args`: it drops a plugin's servers.

## What the agent returns

The action wraps the `schema` it is given in its own:

| Field | | |
|-------|-|-|
| `reply` | always | The answer, posted as written. |
| `notes` | always | Kept in the description, whole, every turn. |
| `threads` | on a PR (`threads: true`) | Answers to unresolved review threads: `id`, `reply`, `resolve`. A `schema` with a `threads` of its own, in the same shape, gets no second one: its `output.threads` are the answers posted, from a turn on the issue as well. |
| `ready` | `ready: true`, on a draft PR | True marks it ready for review. |
| `output` | `schema` given | The fields `schema` asks for. Its `open_questions` are listed and its `boxes` drawn, see [Open questions](#open-questions) and [Boxes](#boxes). |

Beside the turn, in `{scratch_dir}/`: `context.md`, `notes.md`, and on a PR `pr.md`,
`reviews.md`, `issues.md` (each linked issue with its agent's notes) and `diff.md` (every
new-side line numbered). On a branch in conflict with its base, `conflict.md` (see
[A branch in conflict](#a-branch-in-conflict)). And `scratch/`, the agent's own: what it leaves there is there next
turn of the same issue or PR, kept in the repository's Actions cache (restored from the newest
`agent-scratch-<owner>-<repo>-<number>-` entry, saved even when the turn fails). Not artifacts:
a public repository's artifacts are anyone's to download, its caches only its workflows'.

## A branch in conflict

Before the turn, the branch the checkout is on is compared with its base: its pull request's, or
the `base` input's while it has none. `pr.md`, or `context.md` on an issue's turn, gets one line:

- **up to date**, or **behind by N commits, merges clean**: nothing more.
- **in conflict**: `conflict.md` too, which the turn's last line names, so the agent starts out
  knowing.

`conflict.md` has the base and its commit, then for each file:

- what kind of conflict it is: changed or added by both sides, deleted on one, or a submodule
  pointer, with the submodule's own files when both its commits are in the checkout;
- the conflicting hunks from both sides;
- the base's commits that touched it, and the pull requests their headlines name.

It ends with how to resolve it: a merge left uncommitted, which [git/commit](../git/) makes a
merge commit. When the base also changed workflow files, which the App may not write, it says a
person must merge. It is bounded, and says what it cut. The repository's text in it is fenced, as
data.

It needs the history, so give `actions/checkout` `fetch-depth: 0`. It is worked out by
`git merge-tree`, which leaves the checkout as it is. On a shallow checkout, or when anything
goes wrong, a line in the log says so and the turn goes on without it.

## Inputs

| Input | Default | Description |
|---|---|---|
| `github_token` | required | Thread I/O; the App's, so what it posts wakes workflows |
| `app_client_id`, `app_private_key` | `""` | The App's: the steps after the turn post on a token minted as it ends, for a turn past `github_token`'s hour |
| `number` | the event's | For a run started off the thread |
| `agent` | `""` | A Claude Code agent file, or a name Claude Code knows |
| `schema` | `""` | An output schema, inline JSON or a path, the caller's; becomes `output` |
| `settings` | `""` | Claude Code settings, inline JSON or a path, the caller's: a plugin and its agent, say; merged with the live hooks |
| `append_system_prompt` | `""` | This job's extras, inline or a path |
| `prompt` | `""` | The event's turn, for an event with no words |
| `prompt_when` | `quiet` | `quiet`: only when nothing new; `always`: every run, quoted above the reply, folded |
| `unseen` | `false` | With `prompt_when: always`: the thread's trusted messages since the session's last answer follow the prompt, unless the prompt gives them; see [A turn started off the thread](#a-turn-started-off-the-thread) |
| `header` | `""` | Template above the reply: `{{ output.<field> }}`, `{{ link:output.<field> }}` (the file's wiki page when it is in a wiki submodule, else its blob), `{{ run_url }}`, `{{ session_id }}`, `{{ number }}`, `{{ blob }}`. A header with output fields, none of them given, is left off |
| `threads` | `true` | On a PR, the agent answers the unresolved review threads |
| `session_key` | `""` | Resumable session |
| `base` | `""` | The branch this turn's branch merges into, while it has no pull request; see [A branch in conflict](#a-branch-in-conflict) |
| `trusted` | the runner's `CLAUDE_OWNER_ID`, `CLAUDE_TRUSTED_BOTS` | Ids and bots whose messages count |
| `opt_in_label`, `max_runs` | `""`, `0` | The gate |
| `mcp` | `""` | Inline JSON or a file; `${VAR}` from env |
| `compact` | `""` | Compact a resumed session before the turn, steered by these instructions |
| `model`, `max_turns`, `allowed_tools`, `disallowed_tools`, `permission_mode` | the agent's | Per-job overrides |
| `claude_args` | `""` | Extra Claude Code flags |
| `show_full_output` | `false` | Keep false in public repos |
| `scratch_dir` | `.issue` | Thread files; gitignore it |
| `keep_scratch` | `true` | Keep `{scratch_dir}/scratch/` from turn to turn |
| `scratch_cache` | `true` | Restore and save it here; `false` when the workflow does, around the job |
| `comment_id` | `""` | comment/start's: answer in its comment, see below |
| `live_messages` | `false` | The runner's channel takes the flow's pushes into the running turn (claude runner); see below |
| `lane` | `""` | With `live_messages`, the agent's name; the channel's record is kept at its address (`renovate`) |

## Live messages

With `live_messages: true` on the claude runner, the owner's comments reach the agent while it
works, and it can answer them at once. The run loads the runner's agent-flow channel
(`$CLAUDE_MCP_PROFILES/channel.json`, merged into the one MCP file) and its `SessionStart`,
`PostToolBatch`, `Stop` and `StopFailure` hooks (`--settings`), and allows
`mcp__agent-flow__reply`. At `SessionStart` the agent is handed what was sent to the turn before
its session opened, so a turn that answers without another tool call has read it too. On
`StopFailure` the channel's `ended` says the Claude limit stopped the turn, and n8n runs it
again after the reset (R-L12). It needs
only the channel's profile on the runner; without it, it warns and runs as off. The hooks are merged into the `settings`
input's file, so the run has one `--settings`; another in `claude_args` replaces them.

`lane` (one lowercase word, the agent's name) goes to the channel as `AGENT_FLOW_LANE`, and the
channel keeps its record at an address built from it. For `renovate` it also sends the old
callback's `lane`, since a repo has one renovate conversation. Without it the bodies carry no
`lane`.

The placeholder carries `<!-- issue-agent-placeholder {"run_id": N} -->`, since n8n reposts it
under each in-flight reply: the answer and the failure note find it by that. The
answer's seen marker covers the comments and reviews the hook handed over, but never one older
that it did not, so the comment's own queued run finds nothing new and none is lost.

## A turn started off the thread

A workflow that something else starts (a dispatch) gives the turn as `prompt`, with
`prompt_when: always`. Whatever sent that prompt may never have heard of a comment, so with
`unseen: true` the thread itself is asked:

```yaml
    prompt: ${{ github.event.client_payload.prompt }}
    prompt_when: always
    unseen: true
    session_key: spec-${{ github.event.client_payload.number }}
```

- The trusted messages made since the session's last answer follow the prompt, under "Also on
  this thread, and given to no turn yet:". One the prompt already gives, in its words or as a link
  to it (`#issuecomment-<id>`), is not told twice.
- Each answer's seen marker then covers the thread as the turn found it, so the next turn is told
  only of what came after.
- A session's first answer has no marker to start from: it is told nothing more, and the whole
  thread is in `context.md` as ever.

## Open questions

An output with an `open_questions` key ends the answer with them, each a line of text that a reply
answers, above the [boxes](#boxes):

```json
{
  "open_questions": [
    { "text": "Which port?" },
    { "text": "Does it need auth?", "from": 12 }
  ]
}
```

```markdown
**Open questions** — answer in a reply

- Which port?
- Does it need auth? (#12)
```

- `from` is the sub-issue that asked, a number or `owner/name#number` for one in another repository, shown unless the text names it already. An entry without `text` is left out, and with none left
  nothing is shown.
- A question that the output's choice boxes ask in the same words is left to the boxes.
- They go where the boxes go: in the comment or the review's body, by comment/end when it has
  `comment_id`, and never in the `reply` output.
- A parent's running list, kept on the parent issue and on its pull request, is
  [issue-agent/questions](questions/action.yml)'s.

## Boxes

An output with a `boxes` key ends the comment with a checkbox for each box in it, for the
maintainer to tick:

| `kind` | Its other keys | Drawn as |
|---|---|---|
| `choice` | `question`, `answer`, `pick_one` | One answer under its question, with "Pick one." or "Pick any." |
| `sub-issue` | `title`, `why`, `type` (`Feature`, `Task` or `Bug`), and `repo` (`owner/name`) for one that belongs in another repository | A sub-issue to file. Its line names the `repo`, and the marker keeps it |
| `idea` | `title`, `why`, `type` (`Feature` or `Task`), and the `body` its issue is filed with | An issue to file that stands alone. `body` is not in the comment: what reads the tick has it from the output |
| `acceptance` | | "Approve this", when the output's `status` is `ready`, `schema` offers this kind and the issue is no epic |

```json
{
  "status": "ready",
  "boxes": [
    { "kind": "choice", "question": "Which store?", "answer": "Redis", "pick_one": true },
    { "kind": "choice", "question": "Which store?", "answer": "A file", "pick_one": true },
    { "kind": "acceptance" }
  ]
}
```

Choices come first, by question, then sub-issues, then ideas, then the acceptance box. A box without a key it
needs is left out. The acceptance box is drawn when the output's `status` is `ready` and `schema`
offers the kind, with an item of `boxes.items` whose `kind` is the `const` `acceptance`. Such a
task's `ready` output has one whether it listed one or not. With no `schema`, a schema without the
kind, or any other status, none is drawn. Nor on an epic, whose sub-issue boxes are what gets
ticked: an answer that draws a sub-issue box (from `boxes` or `sub_issues`), or any answer on an
issue of the type Epic or one that has sub-issues, open or closed. A pull request is never an epic by its sub-issues.
The hidden marker under them, `<!-- agent-boxes {"v":1,"boxes":[...]} -->`,
lists the boxes in the order of their lines, so what reads a tick needs no text of a line
([an example](lib/test/fixtures/agent-boxes.md)). This action only draws them: acting on a tick is
the reader's.

A choice may also have a `question_key` and a `key`, and a sub-issue or an idea a `key`: names that stay the
same when a later answer asks or offers the same again. The marker carries them, and no line shows
them, so what reads a tick can tell the same option in two comments.

- With `comment_id`, comment/end writes them under everything else in the comment; without it they
  close the reply's comment. They are never in the `reply` output.
- An answer that goes as a review (line comments) ends with them too, in the review's body: a
  tick there is an edit of the review, not of a comment.
- Each comment has its own: a later turn changes nothing in an older comment.
- `sub_issues` in an output that has `boxes` are drawn as sub-issue boxes when `boxes` has none. In
  an output without the key they close the reply as a proposal, which
  [issue-agent/proposal](proposal/action.yml) reads.

## Inside comment/start and comment/end

Given [comment/start](../comment/)'s `comment_id`, the thread comment is the pair's: the agent
posts no placeholder, reply or failure note. Its reply goes to comment/end as a part, with its
seen marker, its notes and its replies to review threads. comment/end posts the answer once: a
comment, or with line comments in its `review` input one review with them under it. It writes the
notes and the thread replies after it, all on its own token, so a turn may outlive the hour of the
token it began with. Its `comment_id` output is where the
comment is when it ends, since n8n may have moved it. Two runs in one job answer in one
comment, and a second turn of the same session starts after the first's answer.

Two runs share one scratchpad cache key, so the workflow keeps it instead, once around the
job, and saves it even when a turn failed:

```yaml
- uses: actions/cache/restore@v6
  with:
    path: .issue/scratch
    key: agent-scratch-${{ github.repository_owner }}-${{ github.event.repository.name }}-${{ env.NUMBER }}-${{ github.run_id }}-${{ github.run_attempt }}
    restore-keys: agent-scratch-${{ github.repository_owner }}-${{ github.event.repository.name }}-${{ env.NUMBER }}-
# ... comment/start, issue-agent with scratch_cache: false, twice, git/commit, comment/end ...
- if: always()
  uses: actions/cache/save@v6
  with:
    path: .issue/scratch
    key: agent-scratch-${{ github.repository_owner }}-${{ github.event.repository.name }}-${{ env.NUMBER }}-${{ github.run_id }}-${{ github.run_attempt }}
```

Without `comment_id` it posts and edits its own comment, as before; that goes when every
caller uses comment/start.

## Outputs

`structured` (the whole response, JSON), `output` (the part `schema` asks for, JSON), `reply`,
`number`, `comment_id` (with comment/start, where its comment is now), `head_sha`, `reviewed_sha`, `session_id`, `cost`, `conclusion`.
`cost` is what this turn spent, in USD. The `total_cost_usd` in the log is the session's total, which
a resumed or forked session starts with.
`reviewed_sha` is the commit the checkout was at when the turn ended, past `head_sha` when a
push was brought in during it: give it to comment/end's `review_sha`.

## Committing the turn

The agent writes; it never commits. The workflow commits its work with
[git/commit](../git/), from its `output`:

```yaml
- id: commit
  if: fromJSON(steps.agent.outputs.output || '{}').commit_message
  continue-on-error: true
  uses: kubed-io/actions/git/commit@main
  with:
    token: ${{ steps.app.outputs.token }}
    branch: ${{ needs.route.outputs.head }}
    message: ${{ fromJSON(steps.agent.outputs.output).commit_message }}
    keep_to: .issue/scratch/uncommitted
- uses: kubed-io/actions/comment/end@main
  with:
    github_token: ${{ steps.app.outputs.token }}
    append: ${{ steps.commit.outputs.summary }}
```

`summary` goes in the answer, so the reply never claims work the branch does not have.

## Reading a session in VS Code

Open it to read it. To continue it there, fork it: `claude --resume <id> --fork-session`.
Two writers on one transcript corrupt it, and the issue never sees what is said in VS Code.
