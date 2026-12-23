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
  const s = form.toSchema(get('bug'));
  assert.equal(s.title, '🐛 Bug');
  assert.deepEqual(Object.keys(s.properties), ['title', 'what-happened', 'expected', 'steps', 'scope', 'logs', 'context']);
  assert.deepEqual(s.required, ['title', 'what-happened', 'expected', 'steps']);
  assert.equal(s.properties['what-happened'].type, 'string');
  assert.equal(s.properties['what-happened'].title, 'What happened?');
  assert.equal(s.additionalProperties, false);
});

test("markdown and an attestation (every option required) are not the agent's to fill", () => {
  const keys = Object.keys(form.toSchema(get('feature')).properties);
  assert.ok(!keys.includes('search'));
  assert.deepEqual(keys, ['title', 'problem', 'solution', 'alternatives', 'context']);
});

test('a placeholder is an example, never a default', () => {
  const p = form.toSchema(get('bug')).properties.scope;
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
  assert.equal(form.pick(FORMS, { type: 'Bug' }).file, 'bug');
  assert.equal(form.pick(FORMS, { type: 'Feature' }).file, 'feature');
  // two Task forms: the first by file name
  assert.equal(form.pick(FORMS, { type: 'Task' }).file, 'agent-task');
  assert.equal(form.pick(FORMS, { template: 'make-workflow' }).file, 'make-workflow');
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
  const issue = form.toIssue(get('bug'), { title: 'The pod CrashLoops', 'what-happened': 'It crashes.', expected: 'It starts.', steps: '1. up', logs: 'boom' });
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
  const issue = form.toIssue(get('agent-task'), { title: 'Drop the gzip', summary: 'x', acceptance: 'y' });
  assert.equal(issue.title, '[task]: Drop the gzip');
  assert.deepEqual(issue.labels, ['enhancement']);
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
  const plain = form.toSchema(get('feature'));
  const s = form.toSchema(get('feature'), pinned('Feature'));
  assert.deepEqual(Object.keys(s.properties), [...Object.keys(plain.properties), 'priority', 'start-date', 'target-date', 'effort']);
  assert.deepEqual(s.required, plain.required);
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.properties.priority, {
    title: 'Priority', type: 'string', enum: ['Urgent', 'High', 'Medium', 'Low'],
    description: 'Current importance level assigned to this issue. Leave it out unless the person asking gave it or it is plain from the issue; never guess it.',
  });
  assert.equal(s.properties['start-date'].type, 'string');
  assert.match(s.properties['start-date'].description, /^Date when work on issue will begin\. A date as YYYY-MM-DD\. Leave it out /);
  assert.deepEqual(form.toSchema(get('feature'), []), plain);
});

test('a text field is a string, a number field a number', () => {
  const p = form.toSchema(get('bug'), KINDS.pinned).properties;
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
  assert.deepEqual(form.fieldValues(get('feature'), pinned('Feature'), item), {
    values: [{ name: 'Priority', field_id: 101, value: 'High' }, { name: 'Target date', field_id: 103, value: '2028-02-29' }],
    wrong: [],
  });
  assert.deepEqual(form.fieldValues(get('bug'), KINDS.pinned, { customer: 'ACME', 'story-points': 0 }).values.map((v) => v.value), ['ACME', 0]);
  assert.deepEqual(form.fieldValues(get('bug'), [], item), { values: [], wrong: [] });
});

test('a value GitHub would not take is named, and the others are kept', () => {
  const got = form.fieldValues(get('feature'), pinned('Feature'), { priority: 'Critical', 'start-date': 'tomorrow', 'target-date': '2026-12-24', effort: 3 });
  assert.deepEqual(got.values.map((v) => v.name), ['Target date']);
  assert.deepEqual(got.wrong, ['priority must be one of: Urgent, High, Medium, Low', 'start-date must be a date as YYYY-MM-DD', 'effort must be one of: High, Medium, Low']);
  for (const d of ['2026-02-30', '2026-13-01', '2026-1-2', '24-12-2026', '2026-12-24T00:00:00Z', ' 2026-12-24']) {
    assert.equal(form.fieldValues(get('feature'), pinned('Feature'), { 'start-date': d }).wrong.length, 1, d);
  }
  assert.deepEqual(form.fieldValues(get('bug'), KINDS.pinned, { customer: 5, 'story-points': '5' }).wrong, ['customer must be text', 'story-points must be a number']);
});
