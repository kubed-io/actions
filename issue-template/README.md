# Issue Template

Turns an issue form into a JSON schema for an agent's output, so the agent writes an issue
the way the form asks for it. Feed `schema` to issue-agent's `schema`.

| Asked for | `schema` is |
|---|---|
| `type: Bug` | the form whose `type:` is Bug, as one issue: a `title`, a property per field, and one per issue field pinned to the type |
| `template: bug` | that form, by file stem |
| neither | a catalog: `sub_issues`, each one of `types` that has a form, a `title` and `why` |

```yaml
- uses: kubed-io/actions/issue-template@main
  id: form
  with:
    type: Bug
- uses: kubed-io/actions/issue-agent@main
  with:
    schema: ${{ steps.form.outputs.schema }}
```

The forms come from `repo`'s `.github/ISSUE_TEMPLATE/`: left out, the organisation's `.github`
repository, where kubed-io keeps them for every repository; given empty (`repo: ''`), the
repository the workflow runs in.

A field is a property by its `id`: an input or textarea a string (a placeholder is an
example), a dropdown one of its options (an array when `multiple`), checkboxes a boolean per
option. Markdown, and checkboxes whose every option is required (an attestation by the
person filing), are left out. `validations.required` makes a property required.
`lib/form.js`'s `toIssue` files a filled item as GitHub files the submitted form.

## Issue fields

The issue fields the organisation pins to the form's type (Priority, Effort, Target date) are
read from GitHub on each run. Each is an optional property beside the form's own, keyed by its
name as a label is (`target-date`), or `field_<key>` when the form has that key: a single select
is one of its options, a date a string as YYYY-MM-DD, text a string, a number a number. Any other
kind is left out.

`issue-template/file` files the form and the fields in one request, and warns about what it left
out:

| When | Then |
|---|---|
| the fields could not be read | the schema is the form alone, and `fields_error` says why |
| a value is no option, or no date | filed without that value |
| GitHub refuses the request (422) | filed without the fields; refused again, without the type too |
| GitHub files the issue and drops a field | the warning names the field |

GitHub refuses the read to `github.token`, whatever the job's permissions: pass `github_token` the
token of an App that has the organisation permission Issue Fields (read). Setting a field takes
`issues: write` on the repository the issue is filed in.

Needs yq (mikefarah), which GitHub's Ubuntu runners and the krm runners have.

| Input | Default | |
|---|---|---|
| `github_token` | `github.token` | Reads the forms' repository, and the issue fields if it is an App's |
| `type` | | Picks the form whose `type:` it is |
| `template` | | Picks a form by file stem |
| `types` | `Feature,Bug` | The types a catalog offers |
| `repo` | `<owner>/.github` | `''` for this repository |

Outputs: `schema` (a file), `form` (a file, for `issue-template/file`), `fields_error`, `template`,
`type`, `labels`, `title_prefix`.
