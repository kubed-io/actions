// What an output asks of its maintainer, as the end of its answer: its `open_questions`, which a
// reply answers, and under them its `boxes`, which a tick answers. The boxes are a
// checkbox line for each and a hidden marker that lists them in the same order. Whatever reads a
// tick (an edit of the comment, or of the review) pairs the marker's boxes with the last that
// many checkbox lines above it, so the two must agree in number and order, and the format is a
// contract: test/fixtures/agent-boxes.md is its example.

const VERSION = 1;
const ICON = { Feature: '✨', Task: '🔧', Bug: '🐛' };
const IDEA_ICON = { Feature: '✨', Task: '🔧' };

// U+2028 and U+2029 too: JavaScript's `^` matches after them, which would make a line to count
const oneLine = (value) => (typeof value === 'string' ? value.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ').trim() : '');

// text that opened a comment could pass for a marker, or hide the lines after it
const shown = (text) => text.replace(/<!--/g, '&lt;!--');

const safe = (json) => json.replace(/>/g, '\\u003e');

// the keys an output names a question or an option by, for the marker alone: whatever reads a tick
// knows the same one by them in a later answer. One that gave none is known by its words.
const keysOf = (from, ...names) => Object.fromEntries(names.map((n) => [n, oneLine(from[n])]).filter(([, key]) => key));

function choicesOf(list) {
  const questions = new Map();
  for (const b of list) {
    const question = oneLine(b.question);
    const answer = oneLine(b.answer);
    if (b.kind !== 'choice' || !question || !answer || typeof b.pick_one !== 'boolean') continue;
    if (!questions.has(question)) questions.set(question, []);
    const asked = questions.get(question);
    // the line above a question's boxes says one thing for them all: what its first box says
    const first = asked[0] || { pick_one: b.pick_one, ...keysOf(b, 'question_key') };
    asked.push({ kind: 'choice', question, answer, pick_one: first.pick_one, ...keysOf(first, 'question_key'), ...keysOf(b, 'key') });
  }
  return [...questions.values()].flat();
}

// `repo`, the repository to file it in where that is another one, is kept as it was given: whatever
// files it says which it takes, and a box that lost it would be filed here
function subIssuesOf(list) {
  return list
    .map((i) => ({ kind: 'sub-issue', title: oneLine(i.title), why: oneLine(i.why), type: i.type, ...keysOf(i, 'repo', 'key') }))
    .filter((i) => i.title && i.why && Object.hasOwn(ICON, i.type));
}

// an idea's `body`, the write-up its issue is filed with, stays in the output: whatever files it has
// it from there, and a comment has no room for several
function ideasOf(list) {
  return list
    .filter((i) => i.kind === 'idea')
    .map((i) => ({ kind: 'idea', title: oneLine(i.title), why: oneLine(i.why), type: i.type, ...keysOf(i, 'key') }))
    .filter((i) => i.title && i.why && Object.hasOwn(IDEA_ICON, i.type));
}

const objects = (list) => (Array.isArray(list) ? list.filter((i) => i && typeof i === 'object') : []);

// Whether a task's ready answer waits for an approval: its output schema says so by offering the
// acceptance kind in `boxes`.
function offersAcceptance(schema) {
  const items = schema?.properties?.boxes?.items;
  return [items, ...(items?.anyOf || items?.oneOf || [])].some((i) => i?.properties?.kind?.const === 'acceptance');
}

// The boxes to draw, in the order they are drawn, without those that lack a key; null when the
// output has no `boxes` key and no acceptance box is due, and its `sub_issues` are then
// proposal.js's to draw.
//
// The acceptance box follows the output's `status` and the task's schema, not what the output
// lists: a ready output of a task that `approves` always has the box to approve it with, and
// anywhere else a tick would approve nothing, so one that was offered is not drawn. An answer
// that proposes sub-issues is an epic's, where their own boxes are what gets ticked.
function boxesOf(output, approves = false) {
  if (!output || typeof output !== 'object') return null;
  const list = objects(output.boxes);
  const offered = subIssuesOf(list.filter((b) => b.kind === 'sub-issue'));
  const proposed = offered.length ? offered : subIssuesOf(objects(output.sub_issues));
  const accept = approves && output.status === 'ready' && !proposed.length;
  if (!accept && !Object.hasOwn(output, 'boxes')) return null;
  return [...choicesOf(list), ...proposed, ...ideasOf(list), ...(accept ? [{ kind: 'acceptance' }] : [])];
}

function headingOf(box) {
  if (box.kind === 'choice') return `**${shown(box.question)}** ${box.pick_one ? 'Pick one.' : 'Pick any.'}`;
  if (box.kind === 'idea') return '**Ideas** — tick one to file it as an issue of its own';
  return box.kind === 'sub-issue' ? '**Sub-issues** — tick one to file it' : '**Ready?**';
}

function lineOf(box) {
  if (box.kind === 'choice') return `- [ ] ${shown(box.answer)}`;
  if (box.kind === 'sub-issue') return `- [ ] ${ICON[box.type]} ${box.type}: ${shown(box.title)}${box.repo ? ` (in ${shown(box.repo)})` : ''} — ${shown(box.why)}`;
  if (box.kind === 'idea') return `- [ ] ${IDEA_ICON[box.type]} ${box.type}: ${shown(box.title)} — ${shown(box.why)}`;
  return '- [ ] Approve this';
}

function render(boxes) {
  if (!boxes.length) return '';
  let above = '';
  const drawn = boxes.map((box) => {
    const heading = headingOf(box);
    const line = heading === above ? lineOf(box) : `\n${heading}\n\n${lineOf(box)}`;
    above = heading;
    return line;
  });
  return `${drawn.join('\n').trimStart()}\n\n<!-- agent-boxes ${safe(JSON.stringify({ v: VERSION, boxes }))} -->`;
}

// the section an output's comment ends with: empty with no box to draw, null when boxesOf is
function sectionOf(output, approves) {
  const boxes = boxesOf(output, approves);
  return boxes && render(boxes);
}

const ASKED = '**Open questions** — answer in a reply';

const fold = (text) => text.replace(/\s+/g, ' ').toLowerCase();

// a line that opened with a task marker would be a checkbox, and only a box is one
const untickable = (text) => text.replace(/^((?:(?:[-*+]|\d+[.)])\s+)*)\[(?=[ xX]\])/, '$1\\[');

// the issue a question came from: a number, of this repository, or `owner/name#number`
function askerOf(from) {
  if (Number.isSafeInteger(from) && from > 0) return `#${from}`;
  return typeof from === 'string' && /^[\w.-]+\/[\w.-]+#[1-9]\d*$/.test(from.trim()) ? from.trim() : '';
}

const names = (text, asker) => new RegExp(`${asker.replaceAll('.', '\\.')}(?!\\d)`, 'i').test(text);

// The output's `open_questions`, listed above its boxes: each a line of text, which a reply
// answers. Empty with none to list, null with no `open_questions` key. The envelope puts a
// question with set answers in `boxes` instead, so one that drawn choice boxes ask is left to
// them: a turn that gave it both ways still asks it once.
function questionsOf(output) {
  if (!output || typeof output !== 'object' || !Object.hasOwn(output, 'open_questions')) return null;
  const boxed = new Set((boxesOf(output) || []).filter((b) => b.kind === 'choice').map((b) => fold(b.question)));
  const lines = objects(output.open_questions)
    .map((q) => ({ text: oneLine(q.text), from: askerOf(q.from) }))
    .filter((q) => q.text && !boxed.has(fold(q.text)))
    // its words may name the sub-issue already
    .map((q) => `- ${untickable(shown(q.text))}${q.from && !names(q.text, q.from) ? ` (${q.from})` : ''}`);
  return lines.length ? `${ASKED}\n\n${lines.join('\n')}` : '';
}

module.exports = { offersAcceptance, boxesOf, render, sectionOf, questionsOf };
