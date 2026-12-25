const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const output = require('../output');
const fake = require('../../../issue-agent/lib/test/fake');

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-output-'));
}

function structured(value) {
  const file = path.join(scratch(), 'structured.json');
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

// a core that also keeps what it logs
function core() {
  const c = fake.core();
  c.logs = [];
  c.info = (m) => c.logs.push(m);
  return c;
}

const INPUTS = {
  AGENT: 'spec',
  NUMBER: '235',
  ADDRESS: 'quick-mcp/spec-235',
  CONTEXT: 'spec-235',
  CONCLUSION: 'success',
  OUTCOME: 'success',
  SESSION_ID: 'sess-1',
  COMMENT_ID: '4242',
  STRUCTURED_FILE: '',
};

// the hand-off file as the runner makes it: empty, in a folder of its own
function handoff(content = '') {
  const file = path.join(scratch(), 'handoff.json');
  fs.writeFileSync(file, content);
  return file;
}

async function write(env = {}, file = handoff()) {
  const c = core();
  const all = { ...INPUTS, ...env };
  if (file !== undefined) all.RUNNER_HANDOFF = file;
  await output.run({ core: c, context: fake.context({ repo: { owner: 'kubed-io', repo: 'Quick-MCP' }, runId: 900 }), env: all });
  return { c, file, written: file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined };
}

const BASE = {
  repo: 'kubed-io/quick-mcp', agent: 'spec', number: '235', address: '',
  context: 'spec-235', conclusion: 'success', outcome: 'success', sessionId: 'sess-1', commentId: '4242', file: '',
};
const body = (over) => output.bodyOf({ ...BASE, ...over });

test('the file holds one object: the turn and the output of the structured file', async () => {
  const file = structured({ reply: 'Done.', output: { spec_path: 'docs/spec.md', ready: true } });
  const { written, c } = await write({ STRUCTURED_FILE: file, TURN: '5f0c-abc' });
  assert.deepEqual(JSON.parse(written), {
    agent: 'spec', number: 235, address: 'quick-mcp/spec-235', context: 'spec-235', turn: '5f0c-abc',
    conclusion: 'success', session_id: 'sess-1', comment_id: 4242, output: { spec_path: 'docs/spec.md', ready: true },
  });
  assert.deepEqual(c.failures, []);
});

const SHA = '0123456789abcdef0123456789abcdef01234567';

test('without a pull request and a commit the file is as it was, byte for byte', async () => {
  const file = structured({ reply: 'Done.', output: { ready: true } });
  const was = '{"agent":"spec","number":235,"address":"quick-mcp/spec-235","context":"spec-235","turn":"5f0c-abc","conclusion":"success","session_id":"sess-1","comment_id":4242,"output":{"ready":true}}';
  assert.equal((await write({ STRUCTURED_FILE: file, TURN: '5f0c-abc' })).written, was);
  assert.equal((await write({ STRUCTURED_FILE: file, TURN: '5f0c-abc', PR: '', SHA: '' })).written, was);
  assert.equal((await write({ STRUCTURED_FILE: file, TURN: '5f0c-abc', PR: ' ', SHA: ' ' })).written, was);
});

test('the pull request and the commit go with the turn: a whole number and a 40-hex string', async () => {
  const file = structured({ reply: 'Done.', output: { ready: true } });
  const { written } = await write({ STRUCTURED_FILE: file, TURN: '5f0c-abc', PR: '51', SHA: ` ${SHA}\n` });
  assert.equal(written, `{"agent":"spec","number":235,"address":"quick-mcp/spec-235","context":"spec-235","turn":"5f0c-abc","conclusion":"success","session_id":"sess-1","comment_id":4242,"pr":51,"sha":"${SHA}","output":{"ready":true}}`);
  assert.deepEqual(Object.keys(body({ pr: '51' })).filter((k) => k === 'pr' || k === 'sha'), ['pr']);
  assert.deepEqual(Object.keys(body({ sha: SHA })).filter((k) => k === 'pr' || k === 'sha'), ['sha']);
});

test('a pull request or a commit that is not one is left out', () => {
  for (const pr of ['0', '-3', '1.5', '51abc', 'x', '#51', undefined, null]) assert.ok(!Object.hasOwn(body({ pr }), 'pr'), String(pr));
  for (const sha of [SHA.slice(1), `${SHA}0`, SHA.toUpperCase(), SHA.replace('0', 'g'), 'main', undefined, null]) assert.ok(!Object.hasOwn(body({ sha }), 'sha'), String(sha));
});

test('a turn that failed still says its pull request and its commit', () => {
  const b = body({ pr: '51', sha: SHA, conclusion: 'failure', outcome: 'failure' });
  assert.deepEqual([b.conclusion, b.pr, b.sha, b.output], ['failure', 51, SHA, null]);
});

test('the file is replaced, not appended to', async () => {
  const { written } = await write({}, handoff('{"stale": true}\n'));
  assert.equal(JSON.parse(written).agent, 'spec');
  assert.equal(JSON.parse(written).stale, undefined);
});

test('the turn goes back as given, and as an empty string without one', () => {
  assert.equal(body({ turn: '5f0c-abc' }).turn, '5f0c-abc');
  assert.equal(body({}).turn, '');
  assert.equal(body({ turn: undefined }).turn, '');
});

test('no file, an unreadable one, or one without an object output: output null', async () => {
  for (const file of ['', '/nonexistent/structured.json', structured('not json'), structured({ reply: 'r' }),
    structured({ output: 'text' }), structured({ output: [1] }), structured([{ output: {} }])]) {
    assert.equal(body({ file }).output, null, file);
  }
  const { written, c } = await write({ STRUCTURED_FILE: '/nonexistent/structured.json' });
  assert.equal(JSON.parse(written).output, null);
  assert.deepEqual(c.failures, []);
});

test('a failed turn: conclusion failure, output null', () => {
  const file = structured({ output: { a: 1 } });
  const b = body({ file, conclusion: 'failure', outcome: 'failure' });
  assert.deepEqual([b.conclusion, b.output], ['failure', null]);
});

test('a cancelled step: cancelled', () => {
  assert.equal(body({ outcome: 'cancelled', conclusion: '' }).conclusion, 'cancelled');
});

test('success from issue-agent but a failed step: failure', () => {
  const file = structured({ output: { a: 1 } });
  const b = body({ file, outcome: 'failure', conclusion: 'success' });
  assert.deepEqual([b.conclusion, b.output], ['failure', null]);
  assert.equal(body({ outcome: 'success', conclusion: '' }).conclusion, 'failure');
});

test('a turn that succeeded and whose commit was refused: a failure, with the reason and its output', async () => {
  const file = structured({ output: { status: 'working', commit_message: 'docs: the plan' } });
  const { written } = await write({ STRUCTURED_FILE: file, OUTCOME: 'failure', REFUSED: ' branch moved\n' });
  const b = JSON.parse(written);
  assert.deepEqual([b.conclusion, b.refused, b.output], ['failure', 'branch moved', { status: 'working', commit_message: 'docs: the plan' }]);
  // no reason, a turn that failed itself, one that was cancelled and one that succeeded have none
  for (const over of [{ refused: '' }, { refused: ' ' }, { refused: 'x', conclusion: 'failure' }, { refused: 'x', outcome: 'cancelled' }]) {
    const other = body({ file, outcome: 'failure', ...over });
    assert.deepEqual([Object.hasOwn(other, 'refused'), other.output], [false, null], JSON.stringify(over));
  }
  assert.ok(!Object.hasOwn(body({ file, refused: 'x' }), 'refused'));
});

test('number 0 or empty: null; comment_id none: null; session_id none: empty', () => {
  for (const number of ['0', '', ' ', 'x', '-3']) assert.equal(body({ number }).number, null, number);
  assert.equal(body({ commentId: '' }).comment_id, null);
  assert.equal(body({ sessionId: undefined }).session_id, '');
});

test('the address when the input is empty: <repository name>/<agent>[-<number>], lower case', () => {
  assert.equal(body({ repo: 'kubed-io/Quick-MCP' }).address, 'quick-mcp/spec-235');
  assert.equal(body({ repo: 'kubed-io/Quick-MCP', number: '0' }).address, 'quick-mcp/spec');
  assert.equal(body({ repo: 'kubed-io/Quick-MCP', number: '' }).address, 'quick-mcp/spec');
  assert.equal(body({ address: 'given/one' }).address, 'given/one');
  assert.equal(body({ repo: 'kubed-io/Quick-MCP', agent: 'Spec' }).address, 'quick-mcp/spec-235');
});

test('over 256 KiB: output null and oversize, with a warning', async () => {
  const file = structured({ output: { doc: 'x'.repeat(300 * 1024) } });
  const { written, c } = await write({ STRUCTURED_FILE: file });
  const object = JSON.parse(written);
  assert.equal(object.output, null);
  assert.ok(object.oversize > 262144);
  assert.match(c.notices.join('\n'), /256 KiB/);
  assert.ok(Buffer.byteLength(written) < 262144);
});

test('just under the limit goes whole', () => {
  const b = body({ file: structured({ output: { doc: 'x'.repeat(1000) } }) });
  assert.equal(output.sized(b, fake.core()).oversize, undefined);
});

test('no RUNNER_HANDOFF, or an empty one: nothing written, one line saying so', async () => {
  for (const file of [undefined, '', '  ']) {
    const c = core();
    const cwd = scratch();
    const before = process.cwd();
    process.chdir(cwd);
    try {
      await output.run({ core: c, context: fake.context({ repo: { owner: 'kubed-io', repo: 'quick-mcp' } }), env: { ...INPUTS, RUNNER_HANDOFF: file } });
    } finally {
      process.chdir(before);
    }
    assert.deepEqual(fs.readdirSync(cwd), [], String(file));
    assert.equal(c.logs.length + c.notices.length, 1);
    assert.match([...c.logs, ...c.notices][0], /RUNNER_HANDOFF/);
    assert.deepEqual(c.failures, []);
  }
});

test('never throws: an unwritable file, a broken context, an empty env', async () => {
  const c1 = (await write({}, path.join(scratch(), 'no', 'such', 'dir', 'handoff.json'))).c;
  assert.deepEqual(c1.failures, []);
  assert.equal(c1.notices.length, 1);
  const c2 = core();
  await assert.doesNotReject(output.run({ core: c2, context: {}, env: { ...INPUTS, RUNNER_HANDOFF: handoff() } }));
  assert.deepEqual(c2.failures, []);
  await assert.doesNotReject(output.run({ core: core(), context: fake.context(), env: {} }));
});
