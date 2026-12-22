const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const resolve = require('../resolve');
const fake = require('../../../issue-agent/lib/test/fake');

// the claude runner's agent collection as its talent-show clone has it: review and spec with a
// schema, spec-draft with settings only
function collection() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-run-'));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  put('review/settings.json', '{"agent":"review"}');
  put('review/schema.json', '{"type":"object"}');
  put('spec/settings.json', '{"agent":"spec"}');
  put('spec/schema.json', '{"type":"object"}');
  put('spec-draft/settings.json', '{"agent":"spec"}');
  return dir;
}

async function run(over) {
  const core = fake.core();
  const env = { CLAUDE_ROLES: collection(), GITHUB_REPOSITORY: 'kubed-io/github', AGENT: 'review', OUTPUT: '', NUMBER: '', CONTEXT: '', ...over };
  await resolve.run({ core, env });
  return { core, env };
}

test('an agent with a schema and output empty: its settings and no schema', async () => {
  const { core, env } = await run({ AGENT: 'review' });
  assert.deepEqual(core.failures, []);
  assert.equal(core.outputs.settings, path.join(env.CLAUDE_ROLES, 'review', 'settings.json'));
  assert.equal(core.outputs.schema, '');
});

test('output naming an agent\'s schema: that schema', async () => {
  const { core, env } = await run({ AGENT: 'review', OUTPUT: 'review' });
  assert.deepEqual(core.failures, []);
  assert.equal(core.outputs.schema, path.join(env.CLAUDE_ROLES, 'review', 'schema.json'));
});

test('spec-draft with output empty: its settings and no schema', async () => {
  const { core, env } = await run({ AGENT: 'spec-draft' });
  assert.deepEqual(core.failures, []);
  assert.equal(core.outputs.settings, path.join(env.CLAUDE_ROLES, 'spec-draft', 'settings.json'));
  assert.equal(core.outputs.schema, '');
});

test('spec-draft with output spec: spec\'s schema', async () => {
  const { core, env } = await run({ AGENT: 'spec-draft', OUTPUT: 'spec' });
  assert.deepEqual(core.failures, []);
  assert.equal(core.outputs.settings, path.join(env.CLAUDE_ROLES, 'spec-draft', 'settings.json'));
  assert.equal(core.outputs.schema, path.join(env.CLAUDE_ROLES, 'spec', 'schema.json'));
});

test('inline JSON output is passed as it is', async () => {
  const inline = '{"type":"object","properties":{"verdict":{"type":"string"}}}';
  const { core } = await run({ OUTPUT: inline });
  assert.deepEqual(core.failures, []);
  assert.equal(core.outputs.schema, inline);
});

test('inline output that is not a JSON object is refused', async () => {
  for (const output of ['{"type":', '{}x']) {
    const { core } = await run({ OUTPUT: output });
    assert.match(core.failures.join(), /output/);
    assert.equal(core.outputs.schema, undefined);
  }
});

test('output naming an agent with no schema.json is refused', async () => {
  const { core } = await run({ OUTPUT: 'spec-draft' });
  assert.match(core.failures.join(), /output names spec-draft, but .*spec-draft\/schema\.json does not exist/);
});

test('output as a path is refused, even to a schema that exists', async () => {
  const { env } = await run({});
  for (const output of ['review/schema.json', `${env.CLAUDE_ROLES}/review/schema.json`, '../review', 'review.json']) {
    const { core } = await run({ OUTPUT: output, CLAUDE_ROLES: env.CLAUDE_ROLES });
    assert.match(core.failures.join(), /output must be a schema's name/, output);
    assert.equal(core.outputs.schema, undefined, output);
  }
});

test('a missing agent is refused, naming its settings file', async () => {
  const { core } = await run({ AGENT: 'nobody' });
  assert.match(core.failures.join(), /no agent nobody: .*nobody\/settings\.json does not exist/);
  assert.equal(core.outputs.settings, undefined);
});

test('a name with a slash or .. is refused before any file is read', async () => {
  for (const agent of ['review/../spec', '../review', 'kubed/review', '..', 'review/']) {
    const { core } = await run({ AGENT: agent });
    assert.match(core.failures.join(), /agent must be an agent's name/, agent);
    assert.equal(core.outputs.settings, undefined, agent);
  }
});

test('a name ending in - and digits is refused: an address must read one way', async () => {
  for (const agent of ['review-12', 'spec-0']) {
    const { core } = await run({ AGENT: agent });
    assert.match(core.failures.join(), /agent must be an agent's name/, agent);
  }
});

test('a name that is not lowercase letters, digits and dashes is refused', async () => {
  for (const agent of ['', 'Review', '1review', '-review', 'review_x', 'review x', 'review\n']) {
    const { core } = await run({ AGENT: agent });
    assert.match(core.failures.join(), /agent must be an agent's name/, JSON.stringify(agent));
  }
});

test('an empty CLAUDE_ROLES is refused: not the claude runner', async () => {
  for (const value of ['', undefined]) {
    const { core } = await run({ CLAUDE_ROLES: value });
    assert.match(core.failures.join(), /CLAUDE_ROLES/);
    assert.equal(core.outputs.settings, undefined);
  }
});

test('the address without a number is <repository name>/<agent>, and the session is new', async () => {
  const { core } = await run({ AGENT: 'review' });
  assert.equal(core.outputs.address, 'github/review');
  assert.equal(core.outputs.number, '');
  assert.equal(core.outputs.session_key, '');
});

test('the address with a number is <repository name>/<agent>-<number>, one session per thread', async () => {
  const { core } = await run({ AGENT: 'review', NUMBER: '5' });
  assert.equal(core.outputs.address, 'github/review-5');
  assert.equal(core.outputs.number, '5');
  assert.equal(core.outputs.session_key, 'review-5');
});

test('issue-agent gets 0 for no number, never empty: empty falls back to the event\'s thread', async () => {
  assert.equal((await run({})).core.outputs.issue_agent_number, '0');
  assert.equal((await run({ NUMBER: '0' })).core.outputs.issue_agent_number, '0');
  assert.equal((await run({ NUMBER: '5' })).core.outputs.issue_agent_number, '5');
});

test('the address is lower case, whatever case the repository is written in', async () => {
  const { core } = await run({ GITHUB_REPOSITORY: 'Kubed-IO/GitHub', NUMBER: '5' });
  assert.equal(core.outputs.address, 'github/review-5');
});

test('context is the session, with or without a number', async () => {
  assert.equal((await run({ NUMBER: '5', CONTEXT: 'family-9' })).core.outputs.session_key, 'family-9');
  assert.equal((await run({ CONTEXT: 'family-9' })).core.outputs.session_key, 'family-9');
});

test('number 0 is no number; anything but a whole number is refused', async () => {
  const zero = await run({ NUMBER: '0' });
  assert.equal(zero.core.outputs.address, 'github/review');
  assert.equal(zero.core.outputs.number, '');
  for (const number of ['-1', '1.5', 'five', '05', '5x']) {
    const { core } = await run({ NUMBER: number });
    assert.match(core.failures.join(), /number/, number);
  }
});

test('bot: the runner\'s owner and bots, then the App\'s bot by id and login', async () => {
  const core = fake.core();
  const github = fake.github({ 'users.getByUsername': { id: 101, login: 'some-app[bot]' } });
  await resolve.bot({ github, core, env: { CLAUDE_OWNER_ID: '7', CLAUDE_TRUSTED_BOTS: '8,other[bot]', APP_SLUG: 'some-app' } });
  assert.deepEqual(core.failures, []);
  assert.deepEqual(github.calls.map((c) => c.params.username), ['some-app[bot]']);
  assert.equal(core.outputs.trusted, '7,8,other[bot],101,some-app[bot]');
});

test('bot: an unset owner or bots list leaves no empty entry', async () => {
  const core = fake.core();
  const github = fake.github({ 'users.getByUsername': { id: 101 } });
  await resolve.bot({ github, core, env: { CLAUDE_OWNER_ID: '', APP_SLUG: 'some-app' } });
  assert.equal(core.outputs.trusted, '101,some-app[bot]');
});

test('bot: a failed lookup fails the step, naming the bot', async () => {
  const core = fake.core();
  const github = fake.github({ 'users.getByUsername': new Error('Not Found') });
  await resolve.bot({ github, core, env: { APP_SLUG: 'some-app' } });
  assert.match(core.failures.join(), /some-app\[bot\]/);
  assert.equal(core.outputs.trusted, undefined);
});
