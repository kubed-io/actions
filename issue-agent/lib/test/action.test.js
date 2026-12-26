// The steps of action.yml after the turn run on the token the job started with, which lasts an hour,
// unless the caller gave the App's key. Inside comment/start and comment/end nothing may be written
// on it: comment/end has a token of its own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const text = fs.readFileSync(path.join(__dirname, '..', '..', 'action.yml'), 'utf8');
const steps = text.split(/^  - (?=name: )/m).slice(1).map((s) => ({ name: s.match(/^name: (.*)$/m)[1], text: s }));
const after = steps.slice(steps.findIndex((s) => s.name === 'Read the Reply') + 1);
const step = (name) => after.find((s) => s.name === name).text;

test('the notes and the thread replies are written here only without comment/start, and never fail the turn', () => {
  for (const name of ['Keep the Notes', 'Answer Review Threads']) {
    assert.match(step(name), /^    if: inputs\.comment_id == '' && /m, name);
    assert.match(step(name), /^    continue-on-error: true$/m, name);
  }
});

test('with comment/start they go on with the answer, the threads only as the caller allows', () => {
  const on = step('Hand the Answer On');
  assert.match(on, /^    if: inputs\.comment_id != '' && /m);
  assert.match(on, /^      THREADS: .*inputs\.threads == 'true'/m);
  for (const name of ['Answer Review Threads', 'Hand the Answer On']) {
    assert.ok(step(name).includes("(steps.gather.outputs.is_pr == 'true' || steps.setup.outputs.threads_from == 'output')"), `${name}: a turn on the issue answers them too`);
  }
  assert.match(on, /^      THREADS_FROM: \$\{\{ steps\.setup\.outputs\.threads_from \}\}$/m);
});

test('a step that posts or hands on the answer still fails the turn', () => {
  for (const name of ['Reply', 'Hand the Answer On']) assert.doesNotMatch(step(name), /continue-on-error/, name);
});
