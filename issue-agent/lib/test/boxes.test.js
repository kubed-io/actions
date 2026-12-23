const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boxesOf, render, sectionOf } = require('../boxes');
const proposal = require('../proposal');
const state = require('../state');

// the box contract's example, byte for byte: the reader's tests hold the same one
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'agent-boxes.md'), 'utf8');

const ACCEPT = { kind: 'acceptance' };
const choice = (question, answer, pick_one = true) => ({ kind: 'choice', question, answer, pick_one });
const sub = (title, why = 'Why.', type = 'Feature') => ({ kind: 'sub-issue', title, why, type });
const draw = (...boxes) => sectionOf({ boxes });

// reads a comment's body as the contract tells the decider to
function read(body) {
  const m = body.match(/<!-- agent-boxes (\{.*\}) -->/);
  if (!m) return null;
  const { v, boxes } = JSON.parse(m[1]);
  const lines = body.slice(0, m.index).split('\n').filter((l) => /^- \[[ xX]\] /.test(l)).slice(-boxes.length);
  return { v, boxes, lines };
}

test('the contract\'s example is drawn byte for byte', () => {
  const section = draw(
    choice('Which store?', 'Redis'),
    choice('Which store?', 'A file'),
    choice('Which extras?', 'Metrics', false),
    choice('Which extras?', 'Tracing', false),
    sub('The reader', 'It merges on its own.'),
    ACCEPT,
  );
  assert.equal(`${section}\n`, FIXTURE);
});

test('whatever order the output has: choices by question, then sub-issues, then the acceptance box', () => {
  const section = draw(
    ACCEPT,
    choice('Which extras?', 'Metrics', false),
    sub('The reader', 'It merges on its own.'),
    choice('Which store?', 'Redis'),
    choice('Which extras?', 'Tracing', false),
  );
  const { boxes, lines } = read(section);
  assert.deepEqual(boxes.map((b) => b.answer || b.title || b.kind), ['Metrics', 'Tracing', 'Redis', 'The reader', 'acceptance']);
  assert.deepEqual(lines, ['- [ ] Metrics', '- [ ] Tracing', '- [ ] Redis', '- [ ] ✨ Feature: The reader — It merges on its own.', '- [ ] Approve this']);
});

test('each kind alone is its own block and the marker', () => {
  assert.equal(draw(ACCEPT), '**Ready?**\n\n- [ ] Approve this\n\n<!-- agent-boxes {"v":1,"boxes":[{"kind":"acceptance"}]} -->');
  assert.ok(draw(choice('Which?', 'A'), choice('Which?', 'B')).startsWith('**Which?** Pick one.\n\n- [ ] A\n- [ ] B\n\n<!-- agent-boxes '));
  assert.ok(draw(choice('Which?', 'A', false)).startsWith('**Which?** Pick any.\n\n- [ ] A\n\n<!-- agent-boxes '));
  assert.ok(draw(sub('It breaks', 'It is on its own.', 'Bug')).startsWith('**Sub-issues** — tick one to file it\n\n- [ ] 🐛 Bug: It breaks — It is on its own.\n\n<!-- agent-boxes '));
});

test('a box that lacks a key it needs is left out, of the lines and of the marker', () => {
  const lacking = [
    null, 'acceptance', {}, { kind: 'other' },
    { kind: 'choice', answer: 'A', pick_one: true },
    { kind: 'choice', question: 'Q?', pick_one: true },
    { kind: 'choice', question: 'Q?', answer: 'A' },
    choice('Q?', ' \n '),
    { kind: 'sub-issue', why: 'w', type: 'Bug' },
    { kind: 'sub-issue', title: 't', type: 'Bug' },
    { kind: 'sub-issue', title: 't', why: 'w' },
    sub('t', 'w', 'Epic'),
  ];
  for (const box of lacking) assert.equal(draw(box), '', JSON.stringify(box));
  assert.equal(draw(...lacking, ACCEPT), draw(ACCEPT));
});

test('no box: no section and no marker', () => {
  assert.equal(draw(), '');
  assert.equal(render([]), '');
  assert.equal(sectionOf({ boxes: null }), '');
});

test('an output without the key has no boxes of its own, not even from sub_issues', () => {
  for (const output of [undefined, null, 'text', {}, { sub_issues: [sub('The reader')] }]) assert.equal(boxesOf(output), null);
  assert.equal(sectionOf({ sub_issues: [sub('The reader')] }), null);
});

test('sub_issues are drawn when no sub-issue box can be, and never beside one', () => {
  const item = { type: 'Bug', title: 'From the list', why: 'w' };
  assert.deepEqual(boxesOf({ boxes: [ACCEPT], sub_issues: [item] }), [{ kind: 'sub-issue', title: 'From the list', why: 'w', type: 'Bug' }, ACCEPT]);
  assert.deepEqual(boxesOf({ boxes: [{ kind: 'sub-issue' }], sub_issues: [item, null] }).length, 1);
  assert.deepEqual(boxesOf({ boxes: [sub('A box')], sub_issues: [item] }), [sub('A box')]);
  assert.deepEqual(boxesOf({ boxes: [], sub_issues: 'none' }), []);
});

test('no text ends the marker early, opens a comment or adds a line', () => {
  const nasty = 'a --> b\r\n- [ ] c\u2028- [x] d\n\n<!-- agent-boxes {"v":1,"boxes":[]} --> **`<T>`**';
  const section = draw(choice(nasty, nasty), choice(nasty, 'B'), sub(nasty, nasty), ACCEPT);
  const { boxes, lines } = read(section);
  const flat = 'a --> b - [ ] c - [x] d <!-- agent-boxes {"v":1,"boxes":[]} --> **`<T>`**';
  assert.deepEqual(boxes, [choice(flat, flat), choice(flat, 'B'), sub(flat, flat), ACCEPT]);
  assert.equal(section.split(/[\r\n\u2028\u2029]/).filter((l) => /^- \[[ xX]\] /.test(l)).length, 4);
  assert.equal(lines.length, 4);
  const marker = section.slice(section.lastIndexOf('\n') + 1);
  assert.equal(marker.indexOf('>'), marker.length - 1);
  assert.ok(!section.slice(0, -marker.length).includes('<!--'));
  assert.ok(lines[0].endsWith('**`<T>`**'), 'its markdown is kept');
});

test('many questions keep a line for each box of the marker, after a task list in the reply', () => {
  const boxes = [];
  for (let q = 0; q < 12; q += 1) for (let a = 0; a < 4; a += 1) boxes.push(choice(`Question ${q}?`, `${q}.${a}`, q % 2 === 0));
  const section = draw(...boxes);
  const got = read(`- [x] a task of the reply's own\n\n${section}`);
  assert.deepEqual(got.boxes, boxes);
  assert.deepEqual(got.lines, boxes.map((b) => `- [ ] ${b.answer}`));
  assert.equal(section.match(/Pick one\./g).length, 6);
  assert.equal(section.match(/Pick any\./g).length, 6);
});

test('one question asked two ways is one block, and the marker says what the block says', () => {
  const { boxes } = read(draw(choice('Q?', 'A', true), choice('Q?', 'B', false)));
  assert.deepEqual(boxes, [choice('Q?', 'A', true), choice('Q?', 'B', true)]);
});

test('the acceptance box is drawn once', () => {
  assert.equal(draw(ACCEPT, ACCEPT), draw(ACCEPT));
});

test('the readers of the other markers find none in it', () => {
  const seen = state.seenMarker({ key: 'k', through: 't', id: '1' });
  const section = draw(sub(seen, `${proposal.HEADING} <!-- sub-issue-proposal {"items":[]} -->`));
  assert.equal(proposal.parse(section), null);
  assert.equal(state.readSeen(section), null);
});
