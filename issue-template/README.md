# Issue Template

Turns what an issue can be filed as into a JSON schema for an agent's output, so the agent
writes the issue the way its type and its form ask for it. Feed `schema` to issue-agent's
`schema`, and what the agent fills to `issue-template/file`.

What can be filed is one flat list of names, the `names` output:

| Name | It is | `schema` is |
|---|---|---|
| `<type>`, such as `task` | the issue type alone; no form file | a `title`, a free `description`, and a property per issue field pinned to the type |
| `<type>:<kind>`, such as `task:code` | one issue form of that type | a `title`, a property per question of the form, and the type's issue fields |

```yaml
- uses: kubed-io/actions/issue-template@main
  id: form
  with:
    name: task
- uses: kubed-io/actions/issue-agent@main
  with:
    schema: ${{ steps.form.outputs.schema }}
```

The types are GitHub's issue types, read on each run, and the kinds are the forms in `repo`'s
`.github/ISSUE_TEMPLATE/`: left out, the organisation's `.github` repository, where kubed-io keeps
them for every repository; given empty (`repo: ''`), the repository the workflow runs in. So a new
form, a new type or a newly pinned field needs no change here.

A form's name is its `type:`, then its file stem without the type in front: `task-code.yml` of
type Task is `task:code`. A file not named for its type keeps its whole stem (`agent-task.yml` of
type Task is `task:agent-task`), and a form with no `type:` has no name. Each name has one line of
description in `names`: the form's `description`, or the type's own for a type alone.

| Asked for | `schema` is |
|---|---|
| `name: task:code` | that name's, as above |
| `type: Bug` | the form whose `type:` is Bug, the first by file name |
| `template: bug-report` | that form, by file stem |
| none of them | a catalog: `sub_issues`, each one of `types` that has a form, a `title` and `why` |

A question is a property by its `id`: an input or textarea a string (a placeholder is an
example), a dropdown one of its options (an array when `multiple`), checkboxes a boolean per
option. Markdown, and checkboxes whose every option is required (an attestation by the
person filing), are left out. `validations.required` makes a property required.

## Issue fields

The issue fields the organisation pins to the type (Priority, Effort, Target date) are read from
GitHub on each run. Each is a property beside the others, never required, and its description
tells the agent to leave it out unless the value was given. It is keyed by its name as a label
is (`target-date`), or `field_<key>` when a question has that key: a single select is one of its
options, a date a string as YYYY-MM-DD, text a string, a number a number. Any other kind is left
out, and so is a field the flow sets itself (`Stage`). A type with nothing pinned has none.

## Filing

`issue-template/file` files what the agent filled as GitHub files the submitted form: the form's
title prefix, a `### <label>` section per question, its labels, its type and the issue fields, in
one request. A type alone is filed with its `description` as the body, word for word. It warns
about what it left out:

| When | Then |
|---|---|
| the fields could not be read | the schema is without them, and `fields_error` says why |
| a value is no option, or no date | filed without that value |
| GitHub refuses the request (422) | filed without the fields; refused again, without the type too |
| GitHub files the issue and drops a field | the warning names the field |

GitHub refuses the read of the fields to `github.token`, whatever the job's permissions: pass
`github_token` the token of an App that has the organisation permission Issue Fields (read).
Setting a field takes `issues: write` on the repository the issue is filed in.

Needs yq (mikefarah), which GitHub's Ubuntu runners and the krm runners have.

| Input | Default | |
|---|---|---|
| `github_token` | `github.token` | Reads the forms' repository, and the issue fields if it is an App's |
| `name` | | Picks by name; wins over `type` and `template` |
| `type` | | Picks the form whose `type:` it is |
| `template` | | Picks a form by file stem |
| `types` | `Feature,Bug` | The types a catalog offers |
| `repo` | `<owner>/.github` | `''` for this repository |

Outputs: `schema` (a file), `form` (a file, for `issue-template/file`), `names` (JSON), `name`,
`fields_error`, `template`, `type`, `labels`, `title_prefix`.
