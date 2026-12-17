const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const registry = require('../registry');
const fake = require('../../../issue-agent/lib/test/fake');

const FIXTURE = path.join(__dirname, 'server.json');

function server(oci = 'docker.io/kubed/x:v0.3.0') {
  return {
    name: 'io.kubed/x',
    version: '0.3.0',
    packages: [
      { registryType: 'pypi', identifier: 'kubed-x', version: '0.3.0', transport: { type: 'stdio' } },
      { registryType: 'oci', identifier: oci, transport: { type: 'stdio' } },
    ],
  };
}

// the fixture copied to a temp file, so a stamp never touches the committed one
function copy() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-registry-')), 'server.json');
  fs.copyFileSync(FIXTURE, file);
  return file;
}

function fetchFrom(status, body) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    return { ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return Object.assign(fn, { calls });
}

test('isPrerelease: a tag with a hyphen', () => {
  assert.equal(registry.isPrerelease('v1.2.0-0'), true);
  assert.equal(registry.isPrerelease('v1.2.0'), false);
});

test('versionFromTag: one leading v goes', () => {
  assert.equal(registry.versionFromTag('v0.4.0'), '0.4.0');
});

test('stampVersion: the version, the pypi version and the OCI tag, on a copy', () => {
  const before = server();
  const frozen = structuredClone(before);
  const stamped = registry.stampVersion(before, '0.4.0');
  assert.equal(stamped.version, '0.4.0');
  assert.equal(stamped.packages[0].version, '0.4.0');
  assert.equal(stamped.packages[1].identifier, 'docker.io/kubed/x:v0.4.0');
  assert.deepEqual(before, frozen);
});

test('stampVersion: a registry port is not the tag', () => {
  const stamped = registry.stampVersion(server('localhost:5000/kubed/x:v1'), '0.4.0');
  assert.equal(stamped.packages[1].identifier, 'localhost:5000/kubed/x:v0.4.0');
});

test('checkVersion: the tag must match what the release commit carried', () => {
  const stamped = registry.stampVersion(server(), '0.4.0');
  assert.doesNotThrow(() => registry.checkVersion(stamped, 'v0.4.0'));
  assert.throws(() => registry.checkVersion(stamped, 'v0.5.0'), (err) => err.message.includes('0.4.0') && err.message.includes('0.5.0'));
});

test('checkVersion: a package left behind fails it too', () => {
  const stale = registry.stampVersion(server(), '0.4.0');
  stale.packages[1].identifier = 'docker.io/kubed/x:v0.3.0';
  assert.throws(() => registry.checkVersion(stale, 'v0.4.0'), /server.json is at 0.3.0, the tag is 0.4.0/);
});

test('publishDecision: a version already there is never sent again', () => {
  assert.equal(registry.publishDecision(['0.3.0', '0.4.0'], '0.4.0'), 'already-published');
  assert.equal(registry.publishDecision(['0.3.0', '0.4.0'], '0.5.0'), 'publish');
});

test('runVersion: rewrites the file in place from a tag or a bare version', async () => {
  for (const version of ['v0.0.7', '0.0.7']) {
    const file = copy();
    const core = fake.core();
    await registry.runVersion({ core, env: { SERVER_JSON: file, VERSION: version } });
    const out = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(core.failures, []);
    assert.equal(out.version, '0.0.7');
    assert.equal(out.packages[1].identifier, 'docker.io/kubed/actions-test:v0.0.7');
  }
});

test('runPublish gate: a prerelease is skipped with its summary', async () => {
  const core = fake.core();
  await registry.runPublish({ core, env: { PHASE: 'gate', TAG: 'v1.2.0-0' } });
  assert.equal(core.outputs.skip, 'true');
  assert.equal(core.outputs.outcome, 'skipped-prerelease');
  assert.match(core.summaryText(), /v1.2.0-0/);
});

test('runPublish prepare: a dry run stamps the tag; a real run refuses a stale file', async () => {
  const file = copy();
  const dry = fake.core();
  await registry.runPublish({ core: dry, env: { PHASE: 'prepare', TAG: 'v0.0.1', DRY_RUN: 'true', SERVER_JSON: file } });
  assert.deepEqual(dry.failures, []);
  assert.equal(dry.outputs.name, 'io.kubed/actions-test');
  assert.equal(dry.outputs.version, '0.0.1');

  const real = fake.core();
  await registry.runPublish({ core: real, env: { PHASE: 'prepare', TAG: 'v0.0.2', DRY_RUN: 'false', SERVER_JSON: file } });
  assert.match(real.failures[0], /the release commit did not carry server.json/);
});

test('runPublish decide: asks the registry for the name\'s versions', async () => {
  const listed = fetchFrom(200, { servers: [{ server: { version: '0.0.1' } }], metadata: { count: 1 } });
  const core = fake.core();
  await registry.runPublish({ core, fetch: listed, env: { PHASE: 'decide', NAME: 'io.kubed/actions-test', VERSION: '0.0.1' } });
  assert.equal(listed.calls[0], 'https://registry.modelcontextprotocol.io/v0.1/servers/io.kubed%2Factions-test/versions');
  assert.equal(core.outputs.decision, 'already-published');

  const fresh = fake.core();
  await registry.runPublish({ core: fresh, fetch: fetchFrom(404, { detail: 'Server not found' }), env: { PHASE: 'decide', NAME: 'io.kubed/new', VERSION: '0.0.1' } });
  assert.equal(fresh.outputs.decision, 'publish');

  const down = fake.core();
  await registry.runPublish({ core: down, fetch: fetchFrom(503, {}), env: { PHASE: 'decide', NAME: 'io.kubed/new', VERSION: '0.0.1' } });
  assert.match(down.failures[0], /503/);
});

test('runPublish decide: follows the registry\'s cursor to a version on a later page', async () => {
  const pages = {
    '': { servers: [{ server: { version: '0.0.2' } }], metadata: { count: 1, nextCursor: 'io.kubed/x:0.0.2' } },
    'io.kubed/x:0.0.2': { servers: [{ server: { version: '0.0.1' } }], metadata: { count: 1 } },
  };
  const calls = [];
  const paged = async (url) => {
    calls.push(url);
    const body = pages[new URL(url).searchParams.get('cursor') || ''];
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const core = fake.core();
  await registry.runPublish({ core, fetch: paged, env: { PHASE: 'decide', NAME: 'io.kubed/x', VERSION: '0.0.1' } });
  assert.equal(core.outputs.decision, 'already-published');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /[?&]cursor=io\.kubed%2Fx%3A0\.0\.2$/);
});

test('runPublish summary: the result from the decision and the publish', async () => {
  const cases = [
    [{ DRY_RUN: 'true', DECISION: 'publish' }, 'dry-run'],
    [{ DRY_RUN: 'false', DECISION: 'already-published' }, 'already-published'],
    [{ DRY_RUN: 'false', DECISION: 'publish', PUBLISH: 'success' }, 'published'],
    [{ DRY_RUN: 'false', DECISION: 'publish', PUBLISH: 'failure' }, 'failed'],
    [{ DRY_RUN: 'true', DECISION: '' }, 'failed'],
  ];
  for (const [env, result] of cases) {
    const core = fake.core();
    await registry.runPublish({ core, env: { PHASE: 'summary', NAME: 'io.kubed/x', VERSION: '0.4.0', ...env } });
    assert.equal(core.outputs.outcome, result, JSON.stringify(env));
    assert.match(core.summaryText(), /io\.kubed\/x/);
  }
});

test('existingVersions rejects a registry that repeats a cursor', async () => {
  const fetchFn = async () => ({
    status: 200,
    ok: true,
    json: async () => ({ servers: [], metadata: { nextCursor: 'same' } }),
  });
  await assert.rejects(registry.existingVersions('io.example/x', fetchFn), /registry returned the cursor same twice/);
});
