// An output's `boxes`, what the agent offers its maintainer to tick, as the end of its answer: a
// checkbox line for each and a hidden marker that lists them in the same order. Whatever reads a
// tick (an edit of the comment, or of the review) pairs the marker's boxes with the last that
// many checkbox lines above it, so the two must agree in number and order, and the format is a
// contract: test/fixtures/agent-boxes.md is its example.

const VERSION = 1;
const ICON = { Feature: '✨', Bug: '🐛' };

// U+2028 and U+2029 too: JavaScript's `^` matches after them, which would make a line to count
const oneLine = (value) => (typeof value === 'string' ? value.replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ').trim() : '');

// text that opened a comment could pass for a marker, or hide the lines after it
const shown = (text) => text.replace(/<!--/g, '&lt;!--');

const safe = (json) => json.replace(/>/g, '\\u003e');

function choicesOf(list) {
  const questions = new Map();
  for (const b of list) {
    const question = oneLine(b.question);
    const answer = oneLine(b.answer);
    if (b.kind !== 'choice' || !question || !answer || typeof b.pick_one !== 'boolean') continue;
    if (!questions.has(question)) questions.set(question, []);
    const asked = questions.get(question);
    // the line above a question's boxes says one thing for them all: what its first box says
    asked.push({ kind: 'choice', question, answer, pick_one: asked.length ? asked[0].pick_one : b.pick_one });
  }
  return [...questions.values()].flat();
}

function subIssuesOf(list) {
  return list
    .map((i) => ({ kind: 'sub-issue', title: oneLine(i.title), why: oneLine(i.why), type: i.type }))
    .filter((i) => i.title && i.why && Object.hasOwn(ICON, i.type));
}

const objects = (list) => (Array.isArray(list) ? list.filter((i) => i && typeof i === 'object') : []);

// The boxes to draw, in the order they are drawn, without those that lack a key; null when the
// output has no `boxes` key, and its `sub_issues` are then proposal.js's to draw.
function boxesOf(output) {
  if (!output || typeof output !== 'object' || !Object.hasOwn(output, 'boxes')) return null;
  const list = objects(output.boxes);
  const offered = subIssuesOf(list.filter((b) => b.kind === 'sub-issue'));
  return [
    ...choicesOf(list),
    ...(offered.length ? offered : subIssuesOf(objects(output.sub_issues))),
    ...(list.some((b) => b.kind === 'acceptance') ? [{ kind: 'acceptance' }] : []),
  ];
}

function headingOf(box) {
  if (box.kind === 'choice') return `**${shown(box.question)}** ${box.pick_one ? 'Pick one.' : 'Pick any.'}`;
  return box.kind === 'sub-issue' ? '**Sub-issues** — tick one to file it' : '**Ready?**';
}

function lineOf(box) {
  if (box.kind === 'choice') return `- [ ] ${shown(box.answer)}`;
  if (box.kind === 'sub-issue') return `- [ ] ${ICON[box.type]} ${box.type}: ${shown(box.title)} — ${shown(box.why)}`;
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

// the section an output's comment ends with: empty with no box to draw, null with no `boxes` key
function sectionOf(output) {
  const boxes = boxesOf(output);
  return boxes && render(boxes);
}

module.exports = { boxesOf, render, sectionOf };
