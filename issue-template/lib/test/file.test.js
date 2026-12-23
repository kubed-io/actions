const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const file = require('../file');
const fake = require('../../../issue-agent/lib/test/fake');

const FORM = path.join(__dirname, 'forms', 'bug-report.json');
const FILLED = { title: 'The pod CrashLoops', 'what-happened': 'It crashes.', expected: 'It starts.', steps: '1. up' };
const env = (over = {}) => ({ FORM, OUTPUT: JSON.stringify(FILLED), PARENT: '33', LABELS: 'agent', ...over });
const names = (g) => g.calls.map((c) => c.name);

test('files the form, links it under the parent, then labels it', async () => {
  const github = fake.github({ 'issues.listSubIssues': [], 'issues.create': { id: 9001, number: 41, html_url: 'u41' }, 'issues.addSubIssue': {}, 'issues.addLabels': [] });
  const core = fake.core();
  await file.run({ github, context: fake.context(), core, env: env() });
  assert.deepEqual(names(github), ['issues.listSubIssues', 'issues.create', 'issues.addSubIssue', 'issues.addLabels']);
  const made = github.calls.find((c) => c.name === 'issues.create').params;
  assert.equal(made.title, 'The pod CrashLoops');
  assert.equal(made.type, 'Bug');
  assert.ok(made.body.startsWith('### Existing issues'));
  assert.deepEqual(github.calls.find((c) => c.name === 'issues.addSubIssue').params.sub_issue_id, 9001);
  assert.deepEqual(github.calls.find((c) => c.name === 'issues.addLabels').params.labels, ['agent']);
  assert.deepEqual(core.outputs, { number: '41', url: 'u41', created: 'true' });
});

test('a sub-issue of the same title is already filed: nothing is created', async () => {
  const github = fake.github({ 'issues.listSubIssues': [{ number: 40, title: 'the pod crashloops ', html_url: 'u40' }] });
  const core = fake.core();
  await file.run({ github, context: fake.context(), core, env: env() });
  assert.deepEqual(names(github), ['issues.listSubIssues']);
  assert.deepEqual(core.outputs, { number: '40', url: 'u40', created: 'false' });
});

test('a refused issue type still files the issue, without it', async () => {
  let first = true;
  const github = fake.github({
    'issues.listSubIssues': [],
    'issues.create': (p) => { if (first && p.type) { first = false; return Object.assign(new Error('type'), { status: 422 }); } return { id: 7, number: 42, html_url: 'u42' }; },
    'issues.addSubIssue': {}, 'issues.addLabels': [],
  });
  const core = fake.core();
  await file.run({ github, context: fake.context(), core, env: env() });
  assert.equal(core.outputs.number, '42');
  assert.equal(github.calls.filter((c) => c.name === 'issues.create').length, 2);
});

test('no title, nothing filed', async () => {
  const github = fake.github({});
  const core = fake.core();
  await file.run({ github, context: fake.context(), core, env: env({ OUTPUT: '{}' }) });
  assert.equal(github.calls.length, 0);
  assert.match(core.failures.join(' '), /no title/);
});

// issue-template's form for a type with pinned fields
const { pinnedTo } = require('../form');
const TYPES = JSON.parse(fs.readFileSync(path.join(__dirname, 'issue-types.json'), 'utf8'));
const withFields = (over = {}) => {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-template-')), 'bug.form.json');
  fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(FORM, 'utf8')), issue_fields: pinnedTo('Bug', TYPES).pinned }));
  return env({ FORM: p, OUTPUT: JSON.stringify({ ...FILLED, priority: 'High', ...over }) });
};
const refusal = (message, status = 422) => Object.assign(new Error(message), { status });
const PRIORITY = [{ issue_field_id: 101, issue_field_name: 'Priority', value: 'High' }];
// a run whose creates are answered in turn; gives what each was sent, and what was said
const filing = async (e, ...answers) => {
  const left = [...answers];
  const github = fake.github({ 'issues.listSubIssues': [], 'issues.create': () => left.shift(), 'issues.addSubIssue': {}, 'issues.addLabels': [] });
  const core = fake.core();
  let threw;
  await file.run({ github, context: fake.context(), core, env: e }).catch((x) => { threw = x; });
  return { core, threw, sent: github.calls.filter((c) => c.name === 'issues.create').map((c) => c.params) };
};
const MADE = { id: 7, number: 42, html_url: 'u42' };

test('the fields are filed in the one create, beside the type, and not in the body', async () => {
  const { core, sent } = await filing(withFields(), { ...MADE, issue_field_values: PRIORITY });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].issue_field_values, [{ field_id: 101, value: 'High' }]);
  assert.equal(sent[0].type, 'Bug');
  assert.ok(!/priority/i.test(sent[0].body));
  assert.deepEqual([core.outputs.number, core.notices], ['42', []]);
});

test('no field filled, none sent', async () => {
  const { sent } = await filing(withFields({ priority: undefined }), MADE);
  assert.ok(!('issue_field_values' in sent[0]));
});

test('refused fields are left out, once, and the type is kept', async () => {
  const { core, sent } = await filing(withFields(), refusal('field_id invalid'), MADE);
  assert.deepEqual(sent.map((p) => [p.type, 'issue_field_values' in p]), [['Bug', true], ['Bug', false]]);
  assert.equal(core.outputs.number, '42');
  assert.deepEqual(core.notices, ['the issue fields Priority were refused (field_id invalid); filed without them']);
});

test('refused without the fields too: the type goes next, then it is a failure', async () => {
  const typed = await filing(withFields(), refusal('type invalid'), refusal('type invalid'), MADE);
  assert.deepEqual(typed.sent.map((p) => [p.type, 'issue_field_values' in p]), [['Bug', true], ['Bug', false], [undefined, false]]);
  assert.equal(typed.core.outputs.number, '42');
  assert.equal(typed.core.notices.length, 2);
  const never = await filing(withFields(), refusal('a'), refusal('b'), refusal('labels invalid'));
  assert.equal(never.sent.length, 3);
  assert.equal(never.threw.message, 'labels invalid');
  // nothing was filed, so nothing says it was
  assert.deepEqual(never.core.notices, []);
});

test('a create that may have landed is never sent again', async () => {
  for (const e of [refusal('Bad gateway', 502), new Error('socket hang up'), refusal('Forbidden', 403)]) {
    const { sent, threw } = await filing(withFields(), e, MADE);
    assert.equal(sent.length, 1, e.message);
    assert.equal(threw, e);
  }
});

test('a value GitHub would not take is left out and named, and the issue is filed', async () => {
  const { core, sent } = await filing(withFields({ effort: 'Huge' }), { ...MADE, issue_field_values: PRIORITY });
  assert.deepEqual(sent[0].issue_field_values, [{ field_id: 101, value: 'High' }]);
  assert.deepEqual(core.notices, ['effort must be one of: High, Medium, Low; filed without it']);
});

test('fields GitHub dropped without a word are named', async () => {
  for (const made of [MADE, { ...MADE, issue_field_values: [] }]) {
    const { core } = await filing(withFields(), made);
    assert.deepEqual(core.notices, ['GitHub does not show the issue fields Priority on #42']);
  }
});

test("a base is filed with its description as the body, its type and its fields", async () => {
  const { named, pinnedTo: pinnedOf } = require('../form');
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-template-')), 'task.form.json');
  fs.writeFileSync(p, JSON.stringify({ ...named([], TYPES, 'task').form, issue_fields: pinnedOf('Task', TYPES).pinned }));
  const { sent } = await filing(env({ FORM: p, OUTPUT: JSON.stringify({ title: 'Drop the gzip', description: 'The inner gzip goes.\n\n- [ ] restores match', effort: 'Low' }) }), MADE);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].title, sent[0].body, sent[0].type, sent[0].labels], ['Drop the gzip', 'The inner gzip goes.\n\n- [ ] restores match', 'Task', []]);
  assert.deepEqual(sent[0].issue_field_values, [{ field_id: 104, value: 'Low' }]);
});
