const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const form = require('../form');

// kubed-io/.github's own forms, as yq reads them
const DIR = path.join(__dirname, 'forms');
const FORMS = fs.readdirSync(DIR).map((n) => ({ file: n.replace(/\.json$/, ''), form: JSON.parse(fs.readFileSync(path.join(DIR, n), 'utf8')) }));
const get = (file) => FORMS.find((f) => f.file === file).form;

test('a form is a schema: a title, a property per field, its required ones', () => {
  const s = form.toSchema(get('bug-report'));
  assert.equal(s.title, '🐛 Bug');
  assert.deepEqual(Object.keys(s.properties), ['title', 'what-happened', 'expected', 'steps', 'scope', 'logs', 'context']);
  assert.deepEqual(s.required, ['title', 'what-happened', 'expected', 'steps']);
  assert.equal(s.properties['what-happened'].type, 'string');
  assert.equal(s.properties['what-happened'].title, 'What happened?');
  assert.equal(s.additionalProperties, false);
});

test("markdown and an attestation (every option required) are not the agent's to fill", () => {
  const keys = Object.keys(form.toSchema(get('feature-request')).properties);
  assert.ok(!keys.includes('search'));
  assert.deepEqual(keys, ['title', 'problem', 'solution', 'alternatives', 'context']);
});

test('a placeholder is an example, never a default', () => {
  const p = form.toSchema(get('bug-report')).properties.scope;
  assert.deepEqual(p.examples, ['e.g. apps/postgresql (data namespace), image kubed/postgresql:vX.Y.Z']);
  assert.equal(p.default, undefined);
});

test('a dropdown is its options, an array when multiple; checkboxes one boolean each', () => {
  const f = { name: 'x', body: [
    { type: 'dropdown', id: 'one', attributes: { label: 'One', options: ['a', 'b'] }, validations: { required: true } },
    { type: 'dropdown', id: 'many', attributes: { label: 'Many', options: ['a', 'b'], multiple: true } },
    { type: 'checkboxes', id: 'pick', attributes: { label: 'Pick', options: [{ label: 'red' }, { label: 'blue', required: true }] } },
    { type: 'input', attributes: { label: 'No Id Here' } },
  ] };
  const s = form.toSchema(f);
  assert.deepEqual(s.properties.one.enum, ['a', 'b']);
  assert.deepEqual(s.properties.many.items.enum, ['a', 'b']);
  assert.equal(s.properties.many.type, 'array');
  assert.deepEqual(Object.keys(s.properties.pick.properties), ['red', 'blue']);
  assert.deepEqual(s.properties.pick.required, ['blue']);
  assert.ok('no-id-here' in s.properties);
  assert.deepEqual(s.required, ['title', 'one']);
});

test('by type: the form whose type: it is; by template: the file stem', () => {
  assert.equal(form.pick(FORMS, { type: 'Bug' }).file, 'bug-report');
  assert.equal(form.pick(FORMS, { type: 'Feature' }).file, 'feature-request');
  // three Task forms: the first by file name
  assert.equal(form.pick(FORMS, { type: 'Task' }).file, 'task-code');
  assert.equal(form.pick(FORMS, { template: 'task-workflow' }).file, 'task-workflow');
  assert.equal(form.pick(FORMS, { type: 'Question' }), null);
  assert.equal(form.pick(FORMS, { template: 'nope' }), null);
});

test('the catalog: sub-issues of the types that have a form, each a type, a title and why', () => {
  const s = form.catalog(FORMS, ['Feature', 'Bug', 'Question']);
  const item = s.properties.sub_issues.items;
  assert.deepEqual(item.properties.type.enum, ['Feature', 'Bug']);
  assert.deepEqual(item.required, ['type', 'title', 'why']);
  assert.ok(item.properties.type.description.includes('Bug: Report something'));
  assert.equal(form.catalog(FORMS, ['Question']), null);
});

test('filed as GitHub files the form: ### label, the value, _No response_ when empty', () => {
  const issue = form.toIssue(get('bug-report'), { title: 'The pod CrashLoops', 'what-happened': 'It crashes.', expected: 'It starts.', steps: '1. up', logs: 'boom' });
  assert.equal(issue.title, 'The pod CrashLoops');
  assert.equal(issue.type, 'Bug');
  assert.deepEqual(issue.labels, []);
  assert.equal(issue.body, [
    '### Existing issues', '', "- [ ] I searched the open issues and this isn't a duplicate.", '',
    '### What happened?', '', 'It crashes.', '',
    '### What did you expect?', '', 'It starts.', '',
    '### Steps to reproduce', '', '1. up', '',
    '### Where? (app / node / component)', '', '_No response_', '',
    '### Logs / output', '', '```shell\nboom\n```', '',
    '### Anything else?', '', '_No response_',
  ].join('\n'));
});

test("a form's title prefix and labels go on the issue", () => {
  const issue = form.toIssue(get('task-research'), { title: 'Which indexes are free?', question: 'x' });
  assert.equal(issue.title, '[question]: Which indexes are free?');
  assert.deepEqual(issue.labels, ['question']);
  assert.equal(issue.type, 'Task');
});

// GitHub's answer to TYPES_QUERY
const TYPES = JSON.parse(fs.readFileSync(path.join(__dirname, 'issue-types.json'), 'utf8'));
const pinned = (type) => form.pinnedTo(type, TYPES).pinned;
// one field of each kind that can be filled, and two that cannot
const KINDS = form.pinnedTo('X', { data: { repository: { issueTypes: { nodes: [{ name: 'X', pinnedFields: [
  { __typename: 'IssueFieldText', name: 'Customer', description: null, fullDatabaseId: '1' },
  { __typename: 'IssueFieldNumber', name: 'Story points', description: 'How big?', fullDatabaseId: '2' },
  { __typename: 'IssueFieldFromTheFuture', name: 'Mood', description: null, fullDatabaseId: '3' },
  { __typename: 'IssueFieldSingleSelect', name: 'Empty', description: null, fullDatabaseId: '4', options: [] },
] }] } } } });

test("the type's pinned fields: its own, by name in any case, with what filing needs", () => {
  assert.deepEqual(pinned('Bug').map((f) => f.name), ['Priority', 'Effort']);
  assert.deepEqual(pinned('Feature').map((f) => [f.name, f.kind, f.id]), [['Priority', 'select', 101], ['Start date', 'date', 102], ['Target date', 'date', 103], ['Effort', 'select', 104]]);
  assert.deepEqual(pinned('bug'), pinned('Bug'));
  assert.equal(form.pinnedTo('Bug', TYPES).why, '');
  // a form with no type has none to read
  assert.deepEqual(form.pinnedTo('', undefined), { pinned: [], why: '' });
});

test('a field of a kind it does not know, or with nothing to choose, is left out', () => {
  assert.deepEqual(KINDS.pinned.map((f) => f.name), ['Customer', 'Story points']);
  assert.equal(KINDS.why, '');
});

test('fields it could not read: none, and why', () => {
  const none = (answer) => { const got = form.pinnedTo('Bug', answer); assert.deepEqual(got.pinned, []); return got.why; };
  assert.equal(none({ data: null, errors: [{ message: 'Resource not accessible by integration' }] }), 'Resource not accessible by integration');
  assert.equal(none({ data: { repository: null }, errors: [{ message: 'a' }, { message: 'b' }, null, {}] }), 'a; b');
  // GitHub refuses each type's fields on their own, in the same words
  assert.equal(none({ data: null, errors: [{ message: 'no' }, { message: 'no' }, { message: 'no' }] }), 'no');
  for (const answer of [undefined, null, {}, { data: {} }, { data: { repository: { issueTypes: null } } }]) assert.equal(none(answer), 'GitHub sent no issue types');
  assert.equal(none({ data: { repository: { issueTypes: { nodes: [null, { name: 'Task', pinnedFields: [] }] } } } }), 'there is no issue type Bug');
  assert.equal(none({ data: { repository: { issueTypes: { nodes: [{ name: 'Bug', pinnedFields: null }] } } } }), 'GitHub sent no fields for the type Bug');
});

test('fields it could read in part: those, and why the rest are missing', () => {
  const [priority] = TYPES.data.repository.issueTypes.nodes[1].pinnedFields;
  const got = form.pinnedTo('Bug', { data: { repository: { issueTypes: { nodes: [{ name: 'Bug', pinnedFields: [priority, null] }] } } }, errors: [{ message: 'no' }] });
  assert.deepEqual([got.pinned.map((f) => f.name), got.why], [['Priority'], 'no']);
});

test("a type's pinned fields sit beside the form's, and are never required", () => {
  const plain = form.toSchema(get('feature-request'));
  const s = form.toSchema(get('feature-request'), pinned('Feature'));
  assert.deepEqual(Object.keys(s.properties), [...Object.keys(plain.properties), 'priority', 'start-date', 'target-date', 'effort']);
  assert.deepEqual(s.required, plain.required);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.properties.priority, {
    title: 'Priority', type: 'string', enum: ['Urgent', 'High', 'Medium', 'Low'],
    description: 'Current importance level assigned to this issue. Leave it out unless the person asking gave it or it is plain from the issue; never guess it.',
  });
  assert.equal(s.properties['start-date'].type, 'string');
  assert.match(s.properties['start-date'].description, /^Date when work on issue will begin\. A date as YYYY-MM-DD\. Leave it out /);
  assert.deepEqual(form.toSchema(get('feature-request'), []), plain);
});

test('a text field is a string, a number field a number', () => {
  const p = form.toSchema(get('bug-report'), KINDS.pinned).properties;
  assert.equal(p.customer.type, 'string');
  assert.match(p.customer.description, /^Leave it out /);
  assert.equal(p['story-points'].type, 'number');
  assert.match(p['story-points'].description, /^How big\? Leave it out /);
});

test('a key the form has is prefixed, so neither is lost', () => {
  const f = { name: 'x', body: [
    { type: 'input', id: 'priority', attributes: { label: 'Which priority class?' } },
    // an attestation is no property, but its key is the form's all the same
    { type: 'checkboxes', id: 'effort', attributes: { label: 'Checks', options: [{ label: 'yes', required: true }] } },
  ] };
  const s = form.toSchema(f, pinned('Bug'));
  assert.deepEqual(Object.keys(s.properties), ['title', 'priority', 'field_priority', 'field_effort']);
  assert.equal(s.properties.priority.title, 'Which priority class?');
  assert.deepEqual(s.properties.field_priority.enum, ['Urgent', 'High', 'Medium', 'Low']);
  const item = { title: 't', priority: 'system-critical', field_priority: 'High' };
  assert.deepEqual(form.fieldValues(f, pinned('Bug'), item).values, [{ name: 'Priority', field_id: 101, value: 'High' }]);
  assert.match(form.toIssue(f, item).body, /### Which priority class\?\n\nsystem-critical/);
  // `title` is every form's, and two fields can come to one key
  const same = ['Title', 'Due date', 'Due-date', '期限'].map((name, i) => ({ name, id: i, kind: 'text' }));
  assert.deepEqual(form.fieldKeys({}, same).map(([k]) => k), ['field_title', 'due-date', 'field_due-date', 'field_']);
});

test('the values to file: what was filled, by field id', () => {
  const item = { title: 't', priority: 'High', 'target-date': '2028-02-29', effort: '', 'start-date': null };
  assert.deepEqual(form.fieldValues(get('feature-request'), pinned('Feature'), item), {
    values: [{ name: 'Priority', field_id: 101, value: 'High' }, { name: 'Target date', field_id: 103, value: '2028-02-29' }],
    wrong: [],
  });
  assert.deepEqual(form.fieldValues(get('bug-report'), KINDS.pinned, { customer: 'ACME', 'story-points': 0 }).values.map((v) => v.value), ['ACME', 0]);
  assert.deepEqual(form.fieldValues(get('bug-report'), [], item), { values: [], wrong: [] });
});

test('a value GitHub would not take is named, and the others are kept', () => {
  const got = form.fieldValues(get('feature-request'), pinned('Feature'), { priority: 'Critical', 'start-date': 'tomorrow', 'target-date': '2026-12-24', effort: 3 });
  assert.deepEqual(got.values.map((v) => v.name), ['Target date']);
  assert.deepEqual(got.wrong, ['priority must be one of: Urgent, High, Medium, Low', 'start-date must be a date as YYYY-MM-DD', 'effort must be one of: High, Medium, Low']);
  for (const d of ['2026-02-30', '2026-13-01', '2026-1-2', '24-12-2026', '2026-12-24T00:00:00Z', ' 2026-12-24']) {
    assert.equal(form.fieldValues(get('feature-request'), pinned('Feature'), { 'start-date': d }).wrong.length, 1, d);
  }
  assert.deepEqual(form.fieldValues(get('bug-report'), KINDS.pinned, { customer: 5, 'story-points': '5' }).wrong, ['customer must be text', 'story-points must be a number']);
});

// what an agent is shown of the names
const listed = (forms, types) => form.names(forms, types).map((n) => n.name);
const named = (name) => form.named(FORMS, TYPES, name);

test("every name: each type's base, then its kinds by name, with a line each", () => {
  const all = form.names(FORMS, TYPES);
  assert.deepEqual(all.map((n) => n.name), ['task', 'task:code', 'task:research', 'task:workflow', 'bug', 'bug:report', 'feature', 'feature:request', 'epic', 'epic:goal']);
  const by = Object.fromEntries(all.map((n) => [n.name, n]));
  assert.equal(by.task.description, 'A specific piece of work');
  assert.equal(by['task:code'].description, get('task-code').description);
  assert.deepEqual([by.task.type, by.task.kind, by.task.file], ['Task', '', '']);
  assert.deepEqual([by['task:workflow'].type, by['task:workflow'].kind, by['task:workflow'].file], ['Task', 'workflow', 'task-workflow']);
  assert.equal(by['epic:goal'].form, get('epic-goal'));
  // a type switched off in the repository is no name
  assert.ok(!all.some((n) => n.type === 'Chore'));
});

test("a form's name is its type and its file stem, without the type in front", () => {
  const name = (file, type) => form.nameOf({ file, form: { type } });
  assert.equal(name('task-code', 'Task'), 'task:code');
  assert.equal(name('Task-Code.yml', 'task'), 'task:code');
  assert.equal(name('feature-request.yaml', 'Feature'), 'feature:request');
  // a file not yet named for its type keeps its whole stem
  assert.equal(name('agent-task', 'Task'), 'task:agent-task');
  assert.equal(name('bug', 'Bug'), 'bug:bug');
  // the form's own type decides, whatever the file says
  assert.equal(name('task-code', 'Bug'), 'bug:task-code');
  // a form with no type can be filed under none
  assert.equal(name('question', undefined), '');
  assert.deepEqual(listed([{ file: 'question', form: { name: 'Q' } }], TYPES), ['task', 'bug', 'feature', 'epic']);
});

test('the names with the forms as they were before they were named for their types', () => {
  const old = [['agent-task', 'Task'], ['bug', 'Bug'], ['feature', 'Feature'], ['make-workflow', 'Task'], ['question', undefined]].map(([file, type]) => ({ file, form: { name: file, type } }));
  assert.deepEqual(listed(old, TYPES), ['task', 'task:agent-task', 'task:make-workflow', 'bug', 'bug:bug', 'feature', 'feature:feature', 'epic']);
});

test("with the types unread, the forms' own types still have a base", () => {
  for (const answer of [undefined, { data: null, errors: [{ message: 'no' }] }]) {
    const all = form.names(FORMS, answer);
    assert.deepEqual(all.map((n) => n.name), ['bug', 'bug:report', 'epic', 'epic:goal', 'feature', 'feature:request', 'task', 'task:code', 'task:research', 'task:workflow']);
    assert.equal(all[0].description, '');
  }
  // a type GitHub does not list, which a form names
  assert.deepEqual(listed([{ file: 'question-open', form: { type: 'Question' } }], TYPES).slice(-2), ['question', 'question:open']);
});

test('two files of one name: the first by file name is it', () => {
  const twice = [{ file: 'task-code.yaml', form: { type: 'Task', description: 'second' } }, { file: 'task-code', form: { type: 'Task', description: 'first' } }];
  const all = form.names(twice, TYPES).filter((n) => n.name === 'task:code');
  assert.deepEqual(all.map((n) => n.description), ['first']);
});

test('a name is found whatever its case, and one that is not there is told the names', () => {
  assert.equal(named('task:code').form, get('task-code'));
  assert.equal(named(' Task:Code ').name, 'task:code');
  assert.equal(named('EPIC').name, 'epic');
  for (const name of ['task:nope', 'nope', '', null, undefined, 'task:']) assert.equal(named(name), null, String(name));
  assert.equal(form.noName(form.names(FORMS, TYPES), 'task:nope'), 'no issue form named task:nope; the names are: task, task:code, task:research, task:workflow, bug, bug:report, feature, feature:request, epic, epic:goal');
});

test("a base is a title, a free description and the type's fields", () => {
  const task = named('task');
  const s = form.toSchema(task.form, pinned('Task'));
  assert.deepEqual(Object.keys(s.properties), ['title', 'description', 'priority', 'effort']);
  assert.deepEqual(s.required, ['title', 'description']);
  assert.equal(s.title, 'Task');
  assert.equal(s.description, 'A specific piece of work');
  assert.equal(s.properties.description.type, 'string');
  assert.equal(s.additionalProperties, false);
  // a field GitHub calls Description is filled beside the base's own
  const field = [{ name: 'Description', id: 9, kind: 'text', description: '' }];
  assert.deepEqual(Object.keys(form.toSchema(task.form, field).properties), ['title', 'description', 'field_description']);
});

test("a base is filed as its description, word for word, under no heading", () => {
  const issue = form.toIssue(named('bug').form, { title: 'It crashes', description: '  It crashes on start.\n\n### Steps\n\n1. up\n' });
  assert.deepEqual(issue, { title: 'It crashes', body: 'It crashes on start.\n\n### Steps\n\n1. up', labels: [], type: 'Bug' });
  assert.equal(form.toIssue(named('bug').form, { title: 't' }).body, '');
});

test('a type with nothing pinned has no fields, and none to miss', () => {
  assert.deepEqual(form.pinnedTo('Epic', TYPES), { pinned: [], why: '' });
  const s = form.toSchema(named('epic').form, pinned('Epic'));
  assert.deepEqual(Object.keys(s.properties), ['title', 'description']);
  assert.deepEqual(Object.keys(form.toSchema(get('epic-goal'), pinned('Epic')).properties), ['title', 'goal', 'scope', 'done', 'context']);
});

test('a field the flow sets itself is no field of any schema, and is never filed', () => {
  const raw = TYPES.data.repository.issueTypes.nodes.find((t) => t.name === 'Task').pinnedFields.map((f) => f.name);
  assert.deepEqual(raw, ['Priority', 'Effort', 'Stage']);
  assert.deepEqual(pinned('Task').map((f) => f.name), ['Priority', 'Effort']);
  assert.deepEqual(pinned('Feature').map((f) => f.name), ['Priority', 'Start date', 'Target date', 'Effort']);
  assert.deepEqual(form.fieldValues(named('task').form, pinned('Task'), { title: 't', description: 'd', stage: 'Build' }), { values: [], wrong: [] });
});
