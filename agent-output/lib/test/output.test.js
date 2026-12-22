const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const output = require('../output');
const fake = require('../../../issue-agent/lib/test/fake');

const TOKEN = 'channel-token-1234';

function structured(value) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-output-')), 'structured.json');
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

// the gate as a local server: `answer` decides each request's fate, every request is kept
async function gate(answer = (req, res) => res.writeHead(200).end('{}')) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      answer(req, res);
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${server.address().port}/gate`;
  return { url, requests, close: () => { server.closeAllConnections(); return new Promise((ok) => server.close(ok)); } };
}

// a core that also keeps what it logs, so a leaked token would show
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
  GITHUB_RUN_ATTEMPT: '2',
};

// a URL or token given as undefined is one the runner does not have
async function send(opts) {
  const { env = {}, url, token, timeout } = { token: TOKEN, ...opts };
  const c = core();
  const all = { ...INPUTS, ...env };
  if (url !== undefined) all.AGENT_FLOW_GATE_URL = url;
  if (token !== undefined) all.AGENT_FLOW_N8N_TOKEN = token;
  await output.run({ core: c, context: fake.context({ repo: { owner: 'kubed-io', repo: 'Quick-MCP' }, runId: 900 }), env: all, timeout });
  return c;
}

const BASE = {
  repo: 'kubed-io/quick-mcp', runId: 900, runAttempt: 2, agent: 'spec', number: '235', address: '',
  context: 'spec-235', conclusion: 'success', outcome: 'success', sessionId: 'sess-1', commentId: '4242', file: '',
};
const body = (over) => output.bodyOf({ ...BASE, ...over });

test('the body from a structured file', () => {
  const file = structured({ reply: 'Done.', notes: 'n', output: { spec_path: 'docs/spec.md', ready: true } });
  assert.deepEqual(body({ file, address: 'quick-mcp/spec-235' }), {
    type: 'output', repo: 'kubed-io/quick-mcp', run_id: 900, run_attempt: 2, agent: 'spec', number: 235,
    address: 'quick-mcp/spec-235', context: 'spec-235', turn: '', conclusion: 'success', session_id: 'sess-1',
    comment_id: 4242, output: { spec_path: 'docs/spec.md', ready: true },
  });
});

test('the turn goes back as given, and as an empty string without one', () => {
  assert.equal(body({ turn: '5f0c-abc' }).turn, '5f0c-abc');
  assert.equal(body({}).turn, '');
  assert.equal(body({ turn: undefined }).turn, '');
});

test('no file, an unreadable one, or one without an object output: output null', () => {
  for (const file of ['', '/nonexistent/structured.json', structured('not json'), structured({ reply: 'r' }),
    structured({ output: 'text' }), structured({ output: [1] }), structured([{ output: {} }])]) {
    assert.equal(body({ file }).output, null, file);
  }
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
});

test('over 256 KiB: output null and oversize, with a warning', async () => {
  const file = structured({ output: { doc: 'x'.repeat(300 * 1024) } });
  const g = await gate();
  try {
    const c = await send({ url: g.url, env: { STRUCTURED_FILE: file } });
    const sent = JSON.parse(g.requests[0].body);
    assert.equal(sent.output, null);
    assert.ok(sent.oversize > 262144);
    assert.match(c.notices.join('\n'), /256 KiB/);
    assert.equal(c.outputs.sent, 'output');
  } finally {
    await g.close();
  }
});

test('just under the limit goes whole', () => {
  const b = body({ file: structured({ output: { doc: 'x'.repeat(1000) } }) });
  assert.equal(output.sized(b, fake.core()).oversize, undefined);
});

test('no URL or no token: a warning, nothing sent', async () => {
  const g = await gate();
  try {
    for (const [url, token] of [[undefined, TOKEN], ['', TOKEN], [g.url, undefined], [g.url, '']]) {
      const c = await send({ url, token });
      assert.equal(c.notices.length, 1, `${url} ${token}`);
      assert.match(c.notices[0], /AGENT_FLOW_GATE_URL or AGENT_FLOW_N8N_TOKEN/);
      assert.deepEqual(c.failures, []);
      assert.equal(c.outputs.sent ?? '', '');
    }
    assert.equal(g.requests.length, 0);
  } finally {
    await g.close();
  }
});

test('the body goes to the gate as JSON, the token in x-agent-flow-token and nowhere else', async () => {
  const g = await gate();
  try {
    const c = await send({ url: g.url, env: { STRUCTURED_FILE: structured({ output: { a: 1 } }) } });
    assert.equal(g.requests.length, 1);
    const [r] = g.requests;
    assert.equal(r.method, 'POST');
    assert.equal(r.url, '/gate');
    assert.equal(r.headers['content-type'], 'application/json');
    assert.equal(r.headers['x-agent-flow-token'], TOKEN);
    const others = Object.entries(r.headers).filter(([k]) => k !== 'x-agent-flow-token');
    assert.ok(!JSON.stringify(others).includes(TOKEN));
    assert.ok(!r.body.includes(TOKEN));
    assert.ok(![...c.notices, ...c.logs].join('\n').includes(TOKEN));
    assert.deepEqual(JSON.parse(r.body), {
      type: 'output', repo: 'kubed-io/Quick-MCP', run_id: 900, run_attempt: 2, agent: 'spec', number: 235,
      address: 'quick-mcp/spec-235', context: 'spec-235', turn: '', conclusion: 'success', session_id: 'sess-1',
      comment_id: 4242, output: { a: 1 },
    });
    assert.equal(c.outputs.sent, 'output');
  } finally {
    await g.close();
  }
});

test('a 500: a warning, one try, never failed, nothing sent', async () => {
  const g = await gate((req, res) => res.writeHead(500).end());
  try {
    const c = await send({ url: g.url });
    assert.equal(g.requests.length, 1);
    assert.match(c.notices.join('\n'), /500/);
    assert.deepEqual(c.failures, []);
    assert.equal(c.outputs.sent ?? '', '');
  } finally {
    await g.close();
  }
});

test('no answer in time: a warning, one try, never failed', async () => {
  const g = await gate(() => {});
  try {
    const c = await send({ url: g.url, timeout: 200 });
    assert.equal(g.requests.length, 1);
    assert.match(c.notices.join('\n'), /not sent/);
    assert.deepEqual(c.failures, []);
    assert.equal(c.outputs.sent ?? '', '');
  } finally {
    await g.close();
  }
  assert.equal(output.TIMEOUT, 10000);
});

test('nothing listening: a warning, never failed', async () => {
  const g = await gate();
  await g.close();
  const c = await send({ url: g.url });
  assert.match(c.notices.join('\n'), /not sent/);
  assert.deepEqual(c.failures, []);
});

test('a redirect is refused: the other host gets nothing, a warning, never failed', async () => {
  const other = await gate();
  const g = await gate((req, res) => res.writeHead(302, { location: other.url }).end());
  try {
    const c = await send({ url: g.url });
    assert.equal(g.requests.length, 1);
    assert.equal(other.requests.length, 0);
    assert.match(c.notices.join('\n'), /not sent/);
    assert.deepEqual(c.failures, []);
    assert.equal(c.outputs.sent ?? '', '');
  } finally {
    await g.close();
    await other.close();
  }
});
