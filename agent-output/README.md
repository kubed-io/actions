# Agent Output

A turn's result, left for the runner to hand off: one JSON object in the file the runner names
in `RUNNER_HANDOFF`, with the agent, the issue or PR, its address, the conversation, the turn, how
the turn ended, its session and comment, the pull request and the commit it left when it has
them, and the `output` part of issue-agent's structured output. It reaches no network and never fails the job; without `RUNNER_HANDOFF` it writes
nothing.

```yaml
- id: run
  uses: kubed-io/actions/issue-agent@main
  with:
    number: ${{ inputs.number }}

- uses: kubed-io/actions/agent-output@main
  if: always()
  with:
    agent: ${{ inputs.agent }}
    number: ${{ inputs.number }}
    conclusion: ${{ steps.run.outputs.conclusion }}
    outcome: ${{ steps.run.outcome }}
    session_id: ${{ steps.run.outputs.session_id }}
    comment_id: ${{ steps.run.outputs.comment_id }}
    structured_file: ${{ steps.run.outputs.structured_file }}
```

| Input | Default | Description |
|---|---|---|
| `agent` | | The agent's name |
| `number` | | The issue or PR the turn was about; empty or 0 for none |
| `address` | `<repository name>/<agent>[-<number>]`, lower case | The agent's address |
| `context` | | The conversation the turn resumed |
| `turn` | | The turn's id, from the dispatch that started it |
| `conclusion` | | issue-agent's `conclusion`; empty when the turn never ran |
| `outcome` | | The issue-agent step's `outcome` |
| `refused` | | Why the commit of a turn that succeeded was refused; empty for none |
| `session_id` | | issue-agent's `session_id` |
| `comment_id` | | issue-agent's `comment_id` |
| `pr` | | The turn's pull request, its number |
| `sha` | | The head commit of the turn's branch once its changes are committed, all 40 characters |
| `structured_file` | | issue-agent's `structured_file`, read for its `output` |

The object's `conclusion` is `success` when both `outcome` and `conclusion` are, `cancelled`
when the step was, and `failure` otherwise; `output` is kept only on a success, and on the failure of a
turn that succeeded and says with `refused` why its commit was not made, which is then a key of the object too. `pr` (a number)
and `sha` (40 hex characters) are keys of the object only when their inputs are given and are
one; without them the object is the same as ever. Over 256 KiB, the object is written without
`output`, its size in `oversize`. No outputs.
