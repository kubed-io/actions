const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const run = require('../run');
const fake = require('../../../issue-agent/lib/test/fake');

const CTX = { repo: { owner: 'kubed-io', repo: 'mcp-kb' } };

test("repo: left out it is the organisation's .github (the input's default); empty, this repository", () => {
  assert.deepEqual(run.repoOf({ FORMS_REPO: 'kubed-io/.github' }, CTX), { owner: 'kubed-io', repo: '.github' });
  assert.deepEqual(run.repoOf({ FORMS_REPO: '' }, CTX), { owner: 'kubed-io', repo: 'mcp-kb' });
  assert.throws(() => run.repoOf({ FORMS_REPO: 'nope' }, CTX), /owner\/name/);
});

function forms() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'issue-template-'));
  const dir = path.join(root, 'forms');
  fs.mkdirSync(dir);
  for (const n of fs.readdirSync(path.join(__dirname, 'forms'))) fs.copyFileSync(path.join(__dirname, 'forms', n), path.join(dir, n));
  return dir;
}

test('build by type: the form, its schema file and what filing needs', () => {
  const core = fake.core();
  run.build({ core, env: { FORMS_DIR: forms(), TYPE: 'Feature', TEMPLATE: '', TYPES: 'Feature,Bug' } });
  assert.equal(core.outputs.template, 'feature');
  assert.equal(core.outputs.type, 'Feature');
  assert.equal(core.outputs.labels, 'enhancement');
  const s = JSON.parse(fs.readFileSync(core.outputs.schema, 'utf8'));
  assert.ok('problem' in s.properties);
});

test('two builds in one job keep both schemas', () => {
  const dir = forms();
  const a = fake.core(); run.build({ core: a, env: { FORMS_DIR: dir, TYPE: 'Bug', TEMPLATE: '', TYPES: 'Feature,Bug' } });
  const b = fake.core(); run.build({ core: b, env: { FORMS_DIR: dir, TYPE: '', TEMPLATE: '', TYPES: 'Feature,Bug' } });
  assert.notEqual(a.outputs.schema, b.outputs.schema);
  assert.ok('what-happened' in JSON.parse(fs.readFileSync(a.outputs.schema, 'utf8')).properties);
});

test('build with neither: the catalog', () => {
  const core = fake.core();
  run.build({ core, env: { FORMS_DIR: forms(), TYPE: '', TEMPLATE: '', TYPES: 'Feature,Bug' } });
  assert.equal(core.outputs.template, '');
  const s = JSON.parse(fs.readFileSync(core.outputs.schema, 'utf8'));
  assert.deepEqual(s.properties.sub_issues.items.properties.type.enum, ['Feature', 'Bug']);
});

test('build of a type with no form fails and names what it looked among', () => {
  const core = fake.core();
  run.build({ core, env: { FORMS_DIR: forms(), TYPE: 'Question', TEMPLATE: '', TYPES: '' } });
  assert.match(core.failures.join(" "), /no form of type Question among .*bug/);
});

const TYPES = JSON.parse(fs.readFileSync(path.join(__dirname, 'issue-types.json'), 'utf8'));
const b64 = (t) => ({ content: Buffer.from(t).toString('base64') });
// a repository of one form, and what GitHub says of its issue types
const repo = (graphql) => fake.github({
  'repos.getContent': (p) => (p.path === '.github/ISSUE_TEMPLATE' ? [{ type: 'file', name: 'bug.yml', path: '.github/ISSUE_TEMPLATE/bug.yml' }] : b64('name: Bug')),
  graphql,
});
const typesIn = (dir) => JSON.parse(fs.readFileSync(path.join(path.dirname(dir), 'issue-types.json'), 'utf8'));

test("fetch: the forms, and the issue types of the forms' repository", async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-template-')), 'forms');
  const github = repo(TYPES.data);
  await run.fetch({ github, context: CTX, core: fake.core(), env: { FORMS_REPO: 'kubed-io/.github', FORMS_DIR: dir } });
  assert.deepEqual(fs.readdirSync(dir), ['bug.yml']);
  assert.deepEqual(typesIn(dir), TYPES);
  assert.deepEqual(github.calls.find((c) => c.name === 'graphql').params, { owner: 'kubed-io', name: '.github' });
});

test('fetch: types GitHub will not give never fail it, and what it did give is kept', async () => {
  for (const [error, want] of [
    [Object.assign(new Error('Request failed'), { errors: [{ message: 'Resource not accessible by integration' }], data: { repository: null } }), { data: { repository: null }, errors: [{ message: 'Resource not accessible by integration' }] }],
    [Object.assign(new Error('Bad gateway'), { status: 502 }), { errors: [{ message: 'Bad gateway' }] }],
  ]) {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'issue-template-')), 'forms');
    const core = fake.core();
    await run.fetch({ github: repo(error), context: CTX, core, env: { FORMS_REPO: 'kubed-io/.github', FORMS_DIR: dir } });
    assert.deepEqual(core.failures, []);
    assert.deepEqual(typesIn(dir), want);
  }
});

test("build: the type's pinned fields are in the schema, and go with the form for filing", () => {
  const dir = forms();
  fs.writeFileSync(path.join(path.dirname(dir), 'issue-types.json'), JSON.stringify(TYPES));
  const core = fake.core();
  run.build({ core, env: { FORMS_DIR: dir, TYPE: 'Feature', TEMPLATE: '', TYPES: '' } });
  const s = JSON.parse(fs.readFileSync(core.outputs.schema, 'utf8'));
  assert.ok(['priority', 'start-date', 'target-date', 'effort'].every((k) => k in s.properties));
  const filed = JSON.parse(fs.readFileSync(core.outputs.form, 'utf8'));
  assert.deepEqual(filed.issue_fields.map((f) => f.name), ['Priority', 'Start date', 'Target date', 'Effort']);
  assert.equal(filed.type, 'Feature');
  assert.equal(core.outputs.fields_error, '');
  assert.deepEqual(core.notices, []);
  // a later call in the job fetches the forms again, over the ones in FORMS_DIR
  assert.notEqual(path.dirname(core.outputs.form), dir);
});

test('build: with the fields unread the schema is the form alone, and it says so', () => {
  const dir = forms();
  fs.writeFileSync(path.join(path.dirname(dir), 'issue-types.json'), JSON.stringify({ errors: [{ message: 'Resource not accessible by integration' }] }));
  const core = fake.core();
  run.build({ core, env: { FORMS_DIR: dir, TYPE: 'Bug', TEMPLATE: '', TYPES: '' } });
  assert.deepEqual(core.failures, []);
  assert.ok(!('priority' in JSON.parse(fs.readFileSync(core.outputs.schema, 'utf8')).properties));
  assert.equal(core.outputs.fields_error, 'Resource not accessible by integration');
  assert.deepEqual(core.notices, ['the issue fields of Bug could not be read (Resource not accessible by integration); the schema is the form alone']);
});

test('build: a form with no type has no fields to miss', () => {
  const core = fake.core();
  run.build({ core, env: { FORMS_DIR: forms(), TYPE: '', TEMPLATE: 'question', TYPES: '' } });
  assert.deepEqual([core.outputs.fields_error, core.notices], ['', []]);
});
