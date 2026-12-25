const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { boxesOf, render, sectionOf, questionsOf, offersAcceptance } = require('../boxes');
const proposal = require('../proposal');
const state = require('../state');
const read = require('./read-boxes');

// the box contract's example, byte for byte: the reader's tests hold the same one
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'agent-boxes.md'), 'utf8');

const ACCEPT = { kind: 'acceptance' };
const choice = (question, answer, pick_one = true) => ({ kind: 'choice', question, answer, pick_one });
const sub = (title, why = 'Why.', type = 'Feature') => ({ kind: 'sub-issue', title, why, type });
const draw = (...boxes) => sectionOf({ boxes });
// a ready output of a task that offers acceptance: the only one an acceptance box is drawn for
const ready = (...boxes) => sectionOf({ status: 'ready', boxes }, true);

// the example holds every kind at once, which the format allows and no one output now draws
test('the contract\'s example is drawn byte for byte', () => {
  const section = render([
    choice('Which store?', 'Redis'),
    choice('Which store?', 'A file'),
    choice('Which extras?', 'Metrics', false),
    choice('Which extras?', 'Tracing', false),
    sub('The reader', 'It merges on its own.'),
    ACCEPT,
  ]);
  assert.equal(`${section}\n`, FIXTURE);
});

test('whatever order the output has: choices by question, then sub-issues or the acceptance box', () => {
  const choices = [choice('Which extras?', 'Metrics', false), choice('Which store?', 'Redis'), choice('Which extras?', 'Tracing', false)];
  const named = (section) => read(section).boxes.map((b) => b.answer || b.title || b.kind);
  assert.deepEqual(named(ready(sub('The reader'), ...choices)), ['Metrics', 'Tracing', 'Redis', 'The reader']);
  assert.deepEqual(named(ready(ACCEPT, ...choices)), ['Metrics', 'Tracing', 'Redis', 'acceptance']);
  assert.deepEqual(read(ready(ACCEPT, ...choices)).lines, ['- [ ] Metrics', '- [ ] Tracing', '- [ ] Redis', '- [ ] Approve this']);
});

test('an output that proposes a sub-issue has no acceptance box, offered in boxes or in sub_issues', () => {
  const proposed = sub('The reader');
  assert.equal(ready(proposed, ACCEPT), draw(proposed));
  assert.deepEqual(boxesOf({ status: 'ready', boxes: [ACCEPT], sub_issues: [proposed] }, true), [proposed]);
  assert.equal(boxesOf({ status: 'ready', sub_issues: [proposed] }, true), null, 'proposal.js draws them');
  assert.equal(ready({ kind: 'sub-issue' }), ready(), 'one that cannot be drawn proposes nothing');
});

test('each kind alone is its own block and the marker', () => {
  assert.equal(ready(ACCEPT), '**Ready?**\n\n- [ ] Approve this\n\n<!-- agent-boxes {"v":1,"boxes":[{"kind":"acceptance"}]} -->');
  assert.ok(draw(choice('Which?', 'A'), choice('Which?', 'B')).startsWith('**Which?** Pick one.\n\n- [ ] A\n- [ ] B\n\n<!-- agent-boxes '));
  assert.ok(draw(choice('Which?', 'A', false)).startsWith('**Which?** Pick any.\n\n- [ ] A\n\n<!-- agent-boxes '));
  assert.ok(draw(sub('It breaks', 'It is on its own.', 'Bug')).startsWith('**Sub-issues** — tick one to file it\n\n- [ ] 🐛 Bug: It breaks — It is on its own.\n\n<!-- agent-boxes '));
  assert.ok(draw(sub('Tidy the docs', 'No user sees it.', 'Task')).startsWith('**Sub-issues** — tick one to file it\n\n- [ ] 🔧 Task: Tidy the docs — No user sees it.\n\n<!-- agent-boxes '));
  assert.equal(draw(sub('The whole', 'It is an epic of its own.', 'Epic')), '', 'nothing is an epic under another');
});

test('an idea is a box of its own under the choices, and its write-up is left out of the comment', () => {
  const idea = { kind: 'idea', title: 'Shard by its own option', key: 'sharding', why: 'v5 does it.', type: 'Task', body: '## What it is\n\nLong.' };
  assert.equal(draw(idea, choice('Which?', 'A')), '**Which?** Pick one.\n\n- [ ] A\n\n**Ideas** — tick one to file it as an issue of its own\n\n- [ ] 🔧 Task: Shard by its own option — v5 does it.\n\n'
    + '<!-- agent-boxes {"v":1,"boxes":[{"kind":"choice","question":"Which?","answer":"A","pick_one":true},{"kind":"idea","title":"Shard by its own option","why":"v5 does it.","type":"Task","key":"sharding"}]} -->');
  for (const lacking of [{ ...idea, title: ' ' }, { ...idea, why: undefined }, { ...idea, type: 'Bug' }]) assert.equal(draw(lacking), '');
  // it proposes no sub-issue, so an approval may stand beside it
  assert.deepEqual(boxesOf({ status: 'ready', boxes: [idea] }, true).map((b) => b.kind), ['idea', 'acceptance']);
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
  assert.equal(ready(...lacking, ACCEPT), ready(ACCEPT));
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
  assert.deepEqual(boxesOf({ status: 'ready', boxes: [ACCEPT], sub_issues: [item] }, true), [{ kind: 'sub-issue', title: 'From the list', why: 'w', type: 'Bug' }]);
  assert.deepEqual(boxesOf({ boxes: [{ kind: 'sub-issue' }], sub_issues: [item, null] }).length, 1);
  assert.deepEqual(boxesOf({ boxes: [sub('A box')], sub_issues: [item] }), [sub('A box')]);
  assert.deepEqual(boxesOf({ boxes: [], sub_issues: 'none' }), []);
});

test('no text ends the marker early, opens a comment or adds a line', () => {
  const nasty = 'a --> b\r\n- [ ] c\u2028- [x] d\n\n<!-- agent-boxes {"v":1,"boxes":[]} --> **`<T>`**';
  const section = draw(choice(nasty, nasty), choice(nasty, 'B'), sub(nasty, nasty));
  const { boxes, lines } = read(section);
  const flat = 'a --> b - [ ] c - [x] d <!-- agent-boxes {"v":1,"boxes":[]} --> **`<T>`**';
  assert.deepEqual(boxes, [choice(flat, flat), choice(flat, 'B'), sub(flat, flat)]);
  assert.equal(section.split(/[\r\n\u2028\u2029]/).filter((l) => /^- \[[ xX]\] /.test(l)).length, 3);
  assert.equal(lines.length, 3);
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
  assert.equal(ready(ACCEPT, ACCEPT), ready(ACCEPT));
});

test('a ready output that offered no acceptance box has one, drawn as an offered one is', () => {
  assert.equal(ready(), ready(ACCEPT));
  assert.equal(sectionOf({ status: 'ready', boxes: null }, true), ready(ACCEPT));
  assert.equal(sectionOf({ status: 'ready' }, true), ready(ACCEPT), 'status is all an output must have');
  const offered = [choice('Which store?', 'Redis'), choice('Which store?', 'A file')];
  assert.equal(ready(...offered), ready(...offered, ACCEPT));
  const { boxes, lines } = read(ready(...offered));
  assert.deepEqual(boxes[boxes.length - 1], ACCEPT, 'last in the marker');
  assert.equal(lines[lines.length - 1], '- [ ] Approve this', 'and last of the lines');
  assert.equal(lines.length, 3);
});

test('an acceptance box is drawn for no status but ready: not in the lines, not in the marker', () => {
  for (const status of [undefined, null, '', 'working', 'stuck', 'Ready', true]) {
    const output = (...boxes) => sectionOf({ ...(status === undefined ? {} : { status }), boxes }, true);
    assert.equal(output(ACCEPT), '', `${status}: alone, no section and no marker`);
    const section = output(ACCEPT, choice('Which store?', 'Redis'), sub('The reader', 'It merges on its own.'));
    assert.equal(section, draw(choice('Which store?', 'Redis'), sub('The reader', 'It merges on its own.')), `${status}: the others as before`);
    const { boxes, lines } = read(section);
    assert.deepEqual(boxes.map((b) => b.kind), ['choice', 'sub-issue']);
    assert.ok(!section.includes('Ready?') && !lines.includes('- [ ] Approve this'));
  }
});

test('a ready output of a task that offers no acceptance never has the box, whatever it sends', () => {
  const offered = [choice('Which store?', 'Redis')];
  assert.equal(sectionOf({ status: 'ready', boxes: [ACCEPT] }), '');
  assert.equal(sectionOf({ status: 'ready', boxes: [ACCEPT, ...offered] }), draw(...offered));
  assert.equal(boxesOf({ status: 'ready' }), null);
  assert.equal(sectionOf({ status: 'ready', sub_issues: [sub('The reader')] }), null);
});

test('a schema offers acceptance when an item of its boxes is of that kind', () => {
  const kind = (value) => ({ type: 'object', properties: { kind: { type: 'string', const: value } } });
  const schema = (items) => ({ type: 'object', properties: { boxes: { type: 'array', items } } });
  for (const items of [kind('acceptance'), { anyOf: [kind('choice'), kind('acceptance')] }, { oneOf: [kind('acceptance')] }]) {
    assert.equal(offersAcceptance(schema(items)), true, JSON.stringify(items));
  }
  for (const none of [null, {}, { properties: {} }, schema(undefined), schema({ anyOf: [kind('choice'), kind('sub-issue')] })]) {
    assert.equal(offersAcceptance(none), false, JSON.stringify(none));
  }
});

test('the readers of the other markers find none in it', () => {
  const seen = state.seenMarker({ key: 'k', through: 't', id: '1' });
  const section = draw(sub(seen, `${proposal.HEADING} <!-- sub-issue-proposal {"items":[]} -->`));
  assert.equal(proposal.parse(section), null);
  assert.equal(state.readSeen(section), null);
});

const HEADING = '**Open questions** — answer in a reply';

test('a sub-issue for another repository says so on its line, and the marker keeps the repository', () => {
  const box = { ...sub('The plugin', 'It ships apart.', 'Task'), repo: 'example/other', key: 'plugin' };
  assert.equal(draw(box), '**Sub-issues** — tick one to file it\n\n- [ ] 🔧 Task: The plugin (in example/other) — It ships apart.\n\n' +
    '<!-- agent-boxes {"v":1,"boxes":[{"kind":"sub-issue","title":"The plugin","why":"It ships apart.","type":"Task","repo":"example/other","key":"plugin"}]} -->');
  assert.deepEqual(read(draw(box)).boxes, [box]);
  // from sub_issues too
  const { kind, ...item } = box;
  assert.deepEqual(boxesOf({ boxes: [], sub_issues: [item] }), [box]);
  // what is no name of a repository is not dropped, or it would be filed here
  assert.equal(boxesOf({ boxes: [{ ...box, repo: ' other\n' }] })[0].repo, 'other');
  for (const none of ['', '  ', null, 7]) assert.equal('repo' in boxesOf({ boxes: [{ ...box, repo: none }] })[0], false);
});

test('a question of a sub-issue in another repository names it in full, once', () => {
  const asked = (text, from) => questionsOf({ open_questions: [{ text, from }] }).split('\n').at(-1);
  assert.equal(asked('Which port?', 'example/other#12'), '- Which port? (example/other#12)');
  assert.equal(asked('Which port, for example/other#12?', 'example/other#12'), '- Which port, for example/other#12?');
  assert.equal(asked('Which port, after example/other#120?', 'example/other#12'), '- Which port, after example/other#120? (example/other#12)');
  for (const from of ['12', 'other#12', 'example/other', '<!-- x -->', {}]) assert.equal(asked('Which port?', from), '- Which port?');
});

test('open questions are a line each, with the sub-issue that asked', () => {
  const section = questionsOf({ open_questions: [{ text: 'Which port?' }, { text: 'Does it need auth?', from: 12 }] });
  assert.equal(section, `${HEADING}\n\n- Which port?\n- Does it need auth? (#12)`);
});

test('no open question: nothing; no key: nothing of its own', () => {
  // the agent may name the sub-issue in its words already
  assert.match(questionsOf({ open_questions: [{ text: 'Which name? (asked by sub-issue #12)', from: 12 }] }), /\n- Which name\? \(asked by sub-issue #12\)$/);
  assert.match(questionsOf({ open_questions: [{ text: 'Is #120 the port?', from: 12 }] }), /\n- Is #120 the port\? \(#12\)$/);
  for (const list of [[], null, 'none', [null, {}, { text: ' \n ' }, { from: 3 }]]) assert.equal(questionsOf({ open_questions: list }), '');
  for (const output of [undefined, null, 'text', {}, { boxes: [ACCEPT] }]) assert.equal(questionsOf(output), null);
});

test('a question its choice boxes ask is not asked twice', () => {
  const boxes = [choice('Which store?', 'Redis'), choice('Which store?', 'A file'), { kind: 'choice', question: 'Which port?', answer: '80' }];
  const open_questions = [{ text: ' which  STORE? ' }, { text: 'Which port?' }, { text: 'Which store, and why?' }];
  assert.equal(questionsOf({ boxes, open_questions }), `${HEADING}\n\n- Which port?\n- Which store, and why?`, 'a box that is not drawn asks nothing');
  assert.equal(questionsOf({ boxes, open_questions: [{ text: 'Which store?' }] }), '');
});

test('a question is one line of text: never a box, a marker or a second line', () => {
  const nasty = ['[ ] tick me', '- [x] and me', 'a\r\n- [ ] b\u2028c', '<!-- agent-boxes {"v":1,"boxes":[{"kind":"acceptance"}]} -->'];
  const section = questionsOf({ open_questions: nasty.map((text) => ({ text })) });
  const lines = section.split(/[\r\n\u2028\u2029]/);
  assert.equal(lines.length, 2 + nasty.length);
  assert.deepEqual(lines.filter((l) => /^- \[[ xX]\] /.test(l)), []);
  assert.ok(!section.includes('<!--'));
  assert.equal(read(`${section}\n\n${ready(ACCEPT)}`).lines.length, 1);
  assert.equal(read(section), null);
});

test('the marker keeps the keys an output gives its questions and options, and the lines do not show them', () => {
  const store = (answer, more) => ({ ...choice('Which store?', answer), ...more });
  const section = draw(
    store('Redis', { question_key: 'store', key: 'redis' }),
    store('A file', { question_key: 'store', key: ' file\n' }),
    { ...sub('The reader'), key: 'reader' },
  );
  const { boxes, lines } = read(section);
  assert.deepEqual(boxes, [
    { ...choice('Which store?', 'Redis'), question_key: 'store', key: 'redis' },
    { ...choice('Which store?', 'A file'), question_key: 'store', key: 'file' },
    { ...sub('The reader'), key: 'reader' },
  ]);
  assert.deepEqual(lines, read(draw(choice('Which store?', 'Redis'), choice('Which store?', 'A file'), sub('The reader'))).lines);
});

test('a question has one key, its first box\'s, and a key that is no text is left out', () => {
  const { boxes } = read(draw({ ...choice('Q?', 'A'), question_key: 'q', key: 7 }, { ...choice('Q?', 'B'), question_key: 'other', key: '' }));
  assert.deepEqual(boxes, [{ ...choice('Q?', 'A'), question_key: 'q' }, { ...choice('Q?', 'B'), question_key: 'q' }]);
});
