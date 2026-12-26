// Every comment the action posts: the "Working on it…" placeholder, the reply it becomes,
// and the note that replaces it when the run does not finish. On a live turn n8n may have
// moved the placeholder, so the reply and the note find it by its run (live.js).
//
// Inside comment/start and comment/end the comment is theirs: the answer goes to comment/end
// as a part (`part`), with the notes and the thread replies beside it, and the run ends by saying
// where the comment is now (`where`).

const fs = require('fs');
const path = require('path');
const { TAG, seenMarker, placeholderMarker } = require('./state');
const { fillHeader, wikisOf, linkTo } = require('./header');
const { settle } = require('./live');
const { sectionOf, questionsOf } = require('./boxes');
const parts = require('../../comment/lib/parts');
const threads = require('./threads');

const SPINNER = '<img src="https://github.com/user-attachments/assets/5ac382c7-e004-429b-8e35-7feb3e8f9c6f" width="14px" height="14px" style="vertical-align: middle; margin-left: 4px;" />';

// what a prompt marks as a message of another agent: the comment it came from, and its words
const MESSAGE = /<!-- message (https:\/\/[^\s>]+) -->\n([\s\S]*?)\n<!-- \/message -->/g;

// A dispatch's prompt is quoted above the answer, so the thread reads as it happened: folded, since
// it can be long, with the link of each message it holds in sight. A slash command (an MCP prompt)
// is an instruction to the agent, not words in the thread, and only the messages in it are quoted.
// Every line inside the fold is a quote, so nothing quoted can end it early, and who reads the
// answer back can leave the fold out.
function quote(prompt) {
  const text = (prompt || '').trim();
  const messages = [...text.matchAll(MESSAGE)];
  const said = text.startsWith('/') ? messages.map((m) => m[2].trim()).join('\n\n') : text;
  if (!said) return '';
  const links = [...new Set(messages.map((m) => m[1]))];
  const from = links.map((url, i) => `[${links.length > 1 ? `message ${i + 1}` : 'this message'}](${url})`).join(', ');
  return `${from ? `<sub>In answer to ${from}</sub>\n\n` : ''}<details><summary>What this answers</summary>\n\n${said.split('\n').map((l) => `> ${l}`).join('\n')}\n\n</details>\n\n`;
}

function placeholder({ prompt, runUrl, runId }) {
  const marker = runId ? `${placeholderMarker(runId)}\n` : '';
  return `${TAG}\n${marker}${quote(prompt)}Working on it… ${SPINNER}\n\n<sub>[Follow the run](${runUrl})</sub>`;
}

// the answer itself: a reply's, or a part of the comment comment/end writes
function answer({ prompt, header, text }) {
  const head = header ? `${header}\n\n` : '';
  return `${head}${quote(prompt)}${text.trim()}`;
}

function reply({ prompt, header, text, runUrl, seen }) {
  const tail = seen && seen.through ? `\n${seenMarker(seen)}` : '';
  return `${TAG}\n${answer({ prompt, header, text })}\n\n<sub>[Run](${runUrl})</sub>${tail}`;
}

// `text`: what the steps that finished had already said
function failure({ prompt, runUrl, text }) {
  const said = (text || '').trim() ? `${text.trim()}\n\n` : '';
  return `${TAG}\n${quote(prompt)}${said}⚠️ I didn't finish this one. [See the run](${runUrl}) for what went wrong.`;
}

function structuredOf(env) {
  return (env.STRUCTURED_FILE && fs.existsSync(env.STRUCTURED_FILE) ? JSON.parse(fs.readFileSync(env.STRUCTURED_FILE, 'utf8')) : {}) || {};
}

// the schema's part of what the turn returned
function outputOf(env) {
  return structuredOf(env).output;
}

function notesOf(env) {
  const { notes } = structuredOf(env);
  return typeof notes === 'string' ? notes : '';
}

// the workflow's template, filled from this run and the schema's output
function headerOf(env) {
  return fillHeader(env.HEADER, {
    output: outputOf(env),
    run_url: env.RUN_URL,
    session_id: env.SESSION_ID,
    number: env.NUMBER,
    blob: env.BLOB,
  }, { link: linkTo({ blob: env.BLOB, wikis: wikisOf(gitmodules(env)) }) });
}

// the checkout's .gitmodules, for links into a wiki submodule; empty when there is none
function gitmodules(env) {
  const file = path.join(env.GITHUB_WORKSPACE || '.', '.gitmodules');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

async function post(github, { owner, repo, issue_number, comment_id, body }) {
  if (comment_id) return github.rest.issues.updateComment({ owner, repo, comment_id, body });
  return github.rest.issues.createComment({ owner, repo, issue_number, body });
}

async function run({ github, context, core }) {
  const env = process.env;
  const { owner, repo } = context.repo;
  const live = env.LIVE === 'true';
  const where = { owner, repo, issue_number: Number(env.NUMBER), comment_id: Number(env.COMMENT_ID) || 0 };

  if (env.MODE === 'ack') {
    const body = placeholder({ prompt: env.PROMPT, runUrl: env.RUN_URL, runId: live ? context.runId : 0 });
    const { data } = await github.rest.issues.createComment({ owner, repo, issue_number: where.issue_number, body });
    core.setOutput('comment_id', String(data.id));
    return;
  }
  if (env.MODE === 'failure') {
    if (live) {
      // a lookup that fails still takes the spinner down where it was first posted
      try {
        where.comment_id = (await settle({ github, context, env })).commentId;
      } catch (e) {
        core.warning(`the placeholder was not looked up (${e.message}); the note goes on the first one`);
      }
    }
    await post(github, { ...where, body: failure({ prompt: env.PROMPT, runUrl: env.RUN_URL }) });
    return;
  }
  if (env.MODE === 'where') {
    // n8n reposts the placeholder under each in-flight reply: the steps after need it now
    let id = Number(env.COMMENT_ID) || 0;
    try {
      id = (await settle({ github, context, env })).commentId || id;
    } catch (e) {
      core.warning(`the placeholder was not looked up (${e.message}); the comment is comment/start's`);
    }
    core.setOutput('comment_id', String(id));
    return;
  }
  if (env.MODE === 'part') {
    parts.addBeside(parts.dirOf(env, env.NUMBER), { notes: notesOf(env), threads: env.THREADS === 'true' ? threads.answersOf(env) : [] });
  }
  if (!(env.REPLY || '').trim()) {
    core.setFailed('the agent wrote no reply');
    return;
  }
  let seen = { key: env.SESSION_KEY, through: env.THROUGH, id: env.THROUGH_ID };
  const output = outputOf(env);
  const questions = questionsOf(output);
  const boxes = sectionOf(output, env.APPROVES === 'true');
  if (env.MODE === 'part') {
    // a dead token leaves the marker where the turn began: a message sent into the turn is shown to
    // the next one again, and the answer goes out
    if (live) {
      try {
        ({ seen } = await settle({ github, context, env, seen }));
      } catch (e) {
        core.warning(`the messages sent into this turn were not looked up (${e.message}); the next turn is shown them again`);
      }
    }
    const dir = parts.dirOf(env, env.NUMBER);
    parts.addPart(dir, 'issue-agent', answer({ prompt: env.PROMPT, header: headerOf(env), text: env.REPLY }));
    if (questions !== null) parts.addQuestions(dir, questions);
    if (boxes !== null) parts.addBoxes(dir, boxes);
    parts.addSeen(dir, seen);
    return;
  }
  if (live) ({ commentId: where.comment_id, seen } = await settle({ github, context, env, seen }));
  const text = [env.REPLY.trimEnd(), questions, boxes].filter(Boolean).join('\n\n');
  const body = () => reply({ prompt: env.PROMPT, header: headerOf(env), text, runUrl: env.RUN_URL, seen });
  let data;
  try {
    ({ data } = await post(github, { ...where, body: body() }));
  } catch (e) {
    // n8n moved the placeholder between the lookup and the edit: once more
    if (!live || e.status !== 404) throw e;
    ({ commentId: where.comment_id, seen } = await settle({ github, context, env, seen: { key: env.SESSION_KEY, through: env.THROUGH, id: env.THROUGH_ID } }));
    ({ data } = await post(github, { ...where, body: body() }));
  }
  // a cancel that lands after this must not overwrite the posted reply
  core.setOutput('posted', 'true');
  // not the placeholder's first id when n8n moved it, or none was left
  if (live) core.setOutput('comment_id', String(data.id));
}

module.exports = { placeholder, answer, reply, failure, headerOf, run };
