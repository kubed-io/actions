// issue-template/file: files what an agent filled against a form, as GitHub files the submitted
// form, then links it under its parent and labels it. Create, link, then label: an issue that
// fails to link never carries the opt-in label, so it can't become a work item of its own.

const fs = require('fs');
const form = require('./form');
const parts = require('../../comment/lib/parts');

const norm = (t) => String(t || '').trim().toLowerCase();

const names = (values) => values.map((v) => v.name).join(', ');

// One issue, with its type and its fields' values in the one request. A 422 filed nothing, so it
// is sent again without the fields, then without the type; any other failure may have filed it,
// and is thrown.
async function create(github, params, type, values) {
  const notes = [];
  for (;;) {
    try {
      const { data: created } = await github.rest.issues.create({
        ...params,
        ...(type ? { type } : {}),
        ...(values.length ? { issue_field_values: values.map(({ field_id, value }) => ({ field_id, value })) } : {}),
      });
      // GitHub drops a value the token may not set, and still answers 201
      const lost = values.filter((v) => !(created.issue_field_values || []).some((s) => s.issue_field_id === v.field_id));
      if (lost.length) notes.push(`GitHub does not show the issue fields ${names(lost)} on #${created.number}`);
      return { created, notes };
    } catch (e) {
      if (e.status !== 422 || (!values.length && !type)) throw e;
      if (values.length) {
        notes.push(`the issue fields ${names(values)} were refused (${e.message}); filed without them`);
        values = [];
      } else {
        notes.push(`the ${type} type was refused (${e.message}); filed without it`);
        type = '';
      }
    }
  }
}

async function run({ github, context, core, env = process.env }) {
  const { owner, repo } = context.repo;
  const parent = Number(env.PARENT);
  const filled = JSON.parse(env.OUTPUT || '{}');
  const asked = JSON.parse(fs.readFileSync(env.FORM, 'utf8'));
  const issue = form.toIssue(asked, filled);
  const { values, wrong } = form.fieldValues(asked, asked.issue_fields || [], filled);
  if (!issue.title.trim()) return core.setFailed('the filled form has no title');

  // the same title under the same parent is the same sub-issue: a tick again files nothing
  // octokit's sub-issue methods where this github-script bundles them, else the routes
  const list = github.rest.issues.listSubIssues || 'GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues';
  const kids = parent ? await github.paginate(list, { owner, repo, issue_number: parent, per_page: 100 }) : [];
  const same = kids.find((k) => norm(k.title) === norm(issue.title));
  if (same) {
    core.setOutput('number', String(same.number));
    core.setOutput('url', same.html_url);
    core.setOutput('created', 'false');
    if (env.NUMBER) parts.addPart(parts.dirOf(env, env.NUMBER), 'filed', `#${same.number} is already filed under #${parent}.`);
    return core.info(`#${parent} already has #${same.number} "${same.title}"`);
  }

  const { created, notes } = await create(github, { owner, repo, title: issue.title, body: issue.body, labels: issue.labels }, issue.type, values);
  for (const note of [...wrong.map((w) => `${w}; filed without it`), ...notes]) core.warning(note);
  const link = { owner, repo, issue_number: parent, sub_issue_id: created.id };
  if (parent) await (github.rest.issues.addSubIssue ? github.rest.issues.addSubIssue(link) : github.request('POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues', link));
  const extra = (env.LABELS || '').split(',').map((l) => l.trim()).filter(Boolean);
  if (extra.length) await github.rest.issues.addLabels({ owner, repo, issue_number: created.number, labels: extra });
  core.setOutput('number', String(created.number));
  core.setOutput('url', created.html_url);
  core.setOutput('created', 'true');
  if (env.NUMBER) parts.addPart(parts.dirOf(env, env.NUMBER), 'filed', `Filed #${created.number} under #${parent}.`);
  core.info(`filed #${created.number} under #${parent}`);
}

module.exports = { run };
