const test = require('node:test');
const assert = require('node:assert/strict');
const lines = require('../lines');
const fake = require('../../../issue-agent/lib/test/fake');

test('a suggestion is fenced, with a fence longer than any backticks inside it', () => {
  assert.equal(lines.commentBody({ body: 'Rename it.', suggestion: 'x = 1' }), 'Rename it.\n\n```suggestion\nx = 1\n```');
  const body = lines.commentBody({ body: 'Fix the doc.', suggestion: 'see ```bash\nls\n```' });
  assert.ok(body.includes('````suggestion\n'));
  assert.ok(body.endsWith('\n````'));
  assert.equal(lines.commentBody({ body: ' Just a note. ' }), 'Just a note.');
});

test('a range goes to GitHub with start_line on the RIGHT; one line without it', () => {
  assert.deepEqual(lines.toGithub({ path: 'a.py', line: 13, start_line: 10, body: 'b' }), { path: 'a.py', line: 13, side: 'RIGHT', body: 'b', start_line: 10, start_side: 'RIGHT' });
  assert.deepEqual(lines.toGithub({ path: 'a.py', line: 12, body: 'b' }), { path: 'a.py', line: 12, side: 'RIGHT', body: 'b' });
});

test('comments not under a review are listed by where they are', () => {
  assert.equal(lines.listed([]), '');
  assert.equal(lines.listed([{ path: 'a.py', line: 15, body: 'Off it.' }, { path: 'b.py', start_line: 2, line: 4, body: 'A range.' }]),
    '**Outside the diff**\n\n- **`a.py:15`**: Off it.\n- **`b.py:2-4`**: A range.');
});

test('the input: nothing in it is no comments, in silence', () => {
  const core = fake.core();
  for (const text of [undefined, '', '  ', 'null', '{}', '{"comments":[]}', '{"comments":null}']) assert.deepEqual(lines.fromInput(text, core), []);
  assert.deepEqual(core.notices, []);
});

test('the input: what is not comments is a warning, never an error, and the good ones are kept', () => {
  const good = { path: 'a.py', line: 1, body: 'x' };
  for (const [text, kept] of [
    ['{"comments": [', []],
    ['"words"', []],
    [JSON.stringify([good]), []],
    ['{"comments": "words"}', []],
    [JSON.stringify({ comments: [good, { path: 'a.py', body: 'no line' }] }), [good]],
  ]) {
    const core = fake.core();
    assert.deepEqual(lines.fromInput(text, core), kept);
    assert.equal(core.notices.length, 1, text);
  }
});

const L = (line) => ({ path: 'a.py', line, body: `c${line}` });

test('two lots on one commit are one lot, the steps\' first', () => {
  const got = lines.join({ commit_id: 'abc', inline: [L(1)], outside: [L(2)] }, { commit_id: 'abc', inline: [L(3)], outside: [L(4)] });
  assert.deepEqual(got, { commit_id: 'abc', inline: [L(1), L(3)], outside: [L(2), L(4)] });
  assert.deepEqual(lines.join(null, got), got);
});

test('on two commits: the input\'s has the review, the other\'s comments are listed by commit', () => {
  const left = { commit_id: 'aaaaaaaaaa', inline: [L(1)], outside: [L(2)] };
  const got = lines.join(left, { commit_id: 'bbbbbbbbbb', inline: [L(3)], outside: [L(4)] });
  assert.equal(got.commit_id, 'bbbbbbbbbb');
  assert.deepEqual(got.inline, [L(3)]);
  assert.equal(lines.inBody(got), '**Outside the diff**\n\n- **`a.py:4`**: c4\n\n**Line comments on aaaaaaa**\n\n- **`a.py:1`**: c1\n- **`a.py:2`**: c2');
  assert.ok(lines.inBody(got, true).startsWith('**Line comments**\n\n- **`a.py:3`**: c3\n- **`a.py:4`**: c4\n\n**Line comments on aaaaaaa**'));
});

test('on two commits, none of the input\'s on the diff: the other keeps its review', () => {
  const left = { commit_id: 'aaaaaaaaaa', inline: [L(1)], outside: [] };
  const got = lines.join(left, { commit_id: '', inline: [], outside: [L(4)], unread: true });
  assert.equal(got.commit_id, 'aaaaaaaaaa');
  assert.deepEqual(got.inline, [L(1)]);
  assert.equal(lines.inBody(got), '**Line comments**\n\n- **`a.py:4`**: c4');
});
