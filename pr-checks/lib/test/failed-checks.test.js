// lib/failed-checks.js is the failure summary's core, shared with the agent flow's n8n tool,
// whose source is in kubed-io/github (private). This holds the copy equal to the source when a
// checkout of it is at hand: AGENT_FLOW_CHECKOUT, else one beside this repository. Without one
// it skips, as in CI here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const COPY = path.join(__dirname, '..', 'failed-checks.js');
const checkout = process.env.AGENT_FLOW_CHECKOUT || path.resolve(__dirname, '../../../../github');
const SOURCE = path.join(checkout, 'agent-flow', 'n8n', 'github', 'failed-checks.js');

test('the copy of the core is the source, byte for byte', { skip: !fs.existsSync(SOURCE) && `no source at ${SOURCE}` }, () => {
  assert.equal(fs.readFileSync(COPY, 'utf8'), fs.readFileSync(SOURCE, 'utf8'));
});

test('the copy is plain code: nothing to import or export, so it loads as the n8n tool pastes it', () => {
  const src = fs.readFileSync(COPY, 'utf8');
  assert.doesNotMatch(src, /^\s*(import|export)\b|\brequire\(|\bmodule\.exports/m);
  const core = new Function(`${src}\nreturn { pickFailures, summarise, FAILING };`)();
  assert.equal(typeof core.pickFailures, 'function');
  assert.equal(typeof core.summarise, 'function');
});
