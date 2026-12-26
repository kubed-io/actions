// The steps of action.yml after the turn. GitHub runs these on the token the job started with, which
// lasts an hour, unless the caller gave the App's key: so one that writes beside the answer may fail,
// and the ones that carry the answer may not depend on it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const text = fs.readFileSync(path.join(__dirname, '..', '..', 'action.yml'), 'utf8');
const steps = text.split(/^  - (?=name: )/m).slice(1).map((s) => ({ name: s.match(/^name: (.*)$/m)[1], text: s }));
const after = steps.slice(steps.findIndex((s) => s.name === 'Read the Reply') + 1);
const step = (name) => after.find((s) => s.name === name);

test('what is written beside the answer may fail and the turn goes on', () => {
  for (const name of ['Keep the Notes', 'Answer Review Threads']) {
    assert.match(step(name).text, /^    continue-on-error: true$/m, name);
  }
});

test('a step that posts or hands on the answer still fails the turn', () => {
  for (const name of ['Reply', 'Hand the Answer On']) {
    assert.doesNotMatch(step(name).text, /continue-on-error/, name);
  }
});
