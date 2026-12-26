// The thread comment comment/start opens and comment/end writes once, and what the steps
// between leave for it, in ${RUNNER_TEMP}/issue-comment/<number>/:
//
//   comment.json      comment/start's: the placeholder's first id and the run link
//   parts/NN-name.md  a step's piece of the answer, markdown; joined in name order
//   questions.md      the open questions of the last turn that could have some, above the boxes
//   boxes.md          the boxes of the last turn that could offer some: they close the answer
//   seen.json         the seen marker of each session that answered, in answer order
//   beside.json       a turn's notes and its replies to review threads (beside.js)
//   lines.json        a step's line comments on the PR's diff: the answer goes as a review
//   final.json        comment/end's: the comment is written, so start's post does nothing
//
// Only the file system: no GitHub, so issue-agent and the comment actions share it.

const fs = require('fs');
const os = require('os');
const path = require('path');

function dirOf(env, number) {
  return path.join(env.RUNNER_TEMP || os.tmpdir(), 'issue-comment', String(Number(number) || 0));
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// a second comment/start on the same thread in one job starts from nothing
function open(dir, info) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'comment.json'), JSON.stringify(info));
}

function commentOf(dir) {
  return readJson(path.join(dir, 'comment.json'), null);
}

// numbered by arrival, so the comment reads in the order the steps ran
function addPart(dir, name, text) {
  const at = path.join(dir, 'parts');
  fs.mkdirSync(at, { recursive: true });
  const n = fs.readdirSync(at).filter((f) => f.endsWith('.md')).length + 1;
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'part';
  const file = path.join(at, `${String(n).padStart(2, '0')}-${slug}.md`);
  fs.writeFileSync(file, `${String(text).trim()}\n`);
  return file;
}

function partsOf(dir) {
  const at = path.join(dir, 'parts');
  if (!fs.existsSync(at)) return [];
  return fs.readdirSync(at).filter((f) => f.endsWith('.md')).sort()
    .map((f) => fs.readFileSync(path.join(at, f), 'utf8').trim())
    .filter(Boolean);
}

// Beside the parts, not one of them: an answer has one set of boxes, under everything else in
// its comment or its review. A turn that offers none takes an earlier turn's down.
function addBoxes(dir, text) {
  keep(dir, 'boxes.md', text);
}

function boxesOf(dir) {
  return kept(dir, 'boxes.md');
}

// The open questions, kept as the boxes are and written above them: a turn with none takes an
// earlier turn's down.
function addQuestions(dir, text) {
  keep(dir, 'questions.md', text);
}

function questionsOf(dir) {
  return kept(dir, 'questions.md');
}

function keep(dir, name, text) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), `${String(text).trim()}\n`);
}

function kept(dir, name) {
  const file = path.join(dir, name);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
}

// one entry per session key: a later turn of the same session moves its own forward
function addSeen(dir, seen, answered = new Date().toISOString()) {
  if (!seen?.through) return;
  const all = seenOf(dir).filter((s) => s.key !== seen.key || s.through > seen.through);
  if (all.some((s) => s.key === seen.key)) return;
  all.push({ key: seen.key, through: seen.through, id: seen.id, answered });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'seen.json'), JSON.stringify(all));
}

function seenOf(dir) {
  const all = readJson(path.join(dir, 'seen.json'), []);
  return Array.isArray(all) ? all : [];
}

// The notes come whole, so a later turn's replace an earlier one's; the thread replies add up.
function addBeside(dir, { notes = '', threads = [] }) {
  const was = besideOf(dir);
  const all = { notes: String(notes || '').trim() ? notes : was.notes, threads: [...was.threads, ...(Array.isArray(threads) ? threads : [])] };
  if (!all.notes && !all.threads.length) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'beside.json'), JSON.stringify(all));
}

function besideOf(dir) {
  const left = readJson(path.join(dir, 'beside.json'), null);
  return { notes: left?.notes || '', threads: left?.threads || [] };
}

// taken once: a reply posted twice stays on the thread twice
function takeBeside(dir) {
  const left = besideOf(dir);
  fs.rmSync(path.join(dir, 'beside.json'), { force: true });
  return left;
}

// line comments on one commit, split by the step that read the diff: on it, and off it
function addLines(dir, { commit_id, inline = [], outside = [] }) {
  const was = linesOf(dir);
  const all = {
    commit_id,
    inline: [...(was?.inline || []), ...inline],
    outside: [...(was?.outside || []), ...outside],
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'lines.json'), JSON.stringify(all));
}

function linesOf(dir) {
  const lines = readJson(path.join(dir, 'lines.json'), null);
  if (!lines?.commit_id) return null;
  return { commit_id: lines.commit_id, inline: lines.inline || [], outside: lines.outside || [] };
}

function finalize(dir, commentId) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'final.json'), JSON.stringify({ comment_id: commentId || 0 }));
}

function isFinal(dir) {
  return fs.existsSync(path.join(dir, 'final.json'));
}

module.exports = { dirOf, open, commentOf, addPart, partsOf, addBoxes, boxesOf, addQuestions, questionsOf, addSeen, seenOf, addBeside, besideOf, takeBeside, addLines, linesOf, finalize, isFinal };
