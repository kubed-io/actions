const test = require('node:test');
const assert = require('node:assert/strict');
const head = require('../head');
const fake = require('./fake');

test('reviewed_sha is the commit the checkout ended on, a push brought in mid-turn included', async () => {
  const core = fake.core();
  const exec = fake.exec('def456');
  await head.run({ core, exec, env: { HEAD_SHA: 'abc123' } });
  assert.deepEqual(exec.calls, [['git', 'rev-parse', 'HEAD']]);
  assert.equal(core.outputs.reviewed_sha, 'def456');
});

test('with no checkout to ask, reviewed_sha is the head the turn read', async () => {
  const core = fake.core();
  await head.run({ core, exec: fake.exec(''), env: { HEAD_SHA: 'abc123' } });
  assert.equal(core.outputs.reviewed_sha, 'abc123');
});
