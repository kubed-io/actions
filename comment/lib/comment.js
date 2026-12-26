// comment/start and comment/end: one thread comment for a whole job. Start posts
// issue-agent's "Working on it…"; the steps between leave parts (parts.js); end writes them
// as the answer, once. When end never does, start's post turns it into the failure note.
//
// The comment is found the way issue-agent and n8n find it: the newest placeholder of this
// run, since n8n reposts it under each in-flight reply. One without the run's marker (`live:
// false`) never moves, so its id is enough.
//
// With line comments (lines.js), a step's or the `review` input's, the answer is one review
// instead: the same body, the comments under it, and the placeholder goes. Either way, one post.
//
// A run whose runner was lost never reaches its post step, and its spinner stays: the next
// start on the thread turns it into the failure note.

const { placeholder, reply, failure } = require('../../issue-agent/lib/comment');
const { TAG, seenMarker, isAgent } = require('../../issue-agent/lib/state');
const { findPlaceholder } = require('../../issue-agent/lib/live');
const parts = require('./parts');
const lines = require('./lines');
const beside = require('./beside');

// the answer: the parts as one reply, a seen marker for each session that answered
function answerBody({ texts, runUrl, seen }) {
  return `${reply({ text: texts.join('\n\n'), runUrl })}${markers(seen)}`;
}

// what finished is kept, and its sessions' markers with it: their messages were answered
function failureBody({ prompt, texts, asks = [], runUrl, seen }) {
  const asked = asks.filter(Boolean).map((a) => `\n\n${a}`).join('');
  return `${failure({ prompt, runUrl, text: texts.join('\n\n') })}${asked}${texts.length ? markers(seen) : ''}`;
}

// what the last turn asks of its maintainer, in the order it closes an answer
function asksOf(dir) {
  return [parts.questionsOf(dir), parts.boxesOf(dir)];
}

function markers(seen) {
  return seen.map(({ key, through, id }) => `\n${seenMarker({ key, through, id })}`).join('');
}

// the newest placeholder of this run, or the id last known
async function locate({ github, context, number, known }) {
  const comments = await github.paginate(github.rest.issues.listComments, { ...context.repo, issue_number: number, per_page: 100 });
  return findPlaceholder(comments, context.runId)?.id || known || 0;
}

// an edit of a comment n8n moved meanwhile is looked up once more; none left, a new one
async function write({ github, context, number, known, body }) {
  let id = await locate({ github, context, number, known });
  for (let i = 0; i < 2 && id; i += 1) {
    try {
      return (await github.rest.issues.updateComment({ ...context.repo, comment_id: id, body })).data;
    } catch (e) {
      if (e.status !== 404) throw e;
      id = await locate({ github, context, number, known: 0 });
    }
  }
  return (await github.rest.issues.createComment({ ...context.repo, issue_number: number, body })).data;
}

// a placeholder's last line, whether or not it has the run's marker (a `live: false` one has none)
const SPINNING = /Working on it… <img [^>]*\/>\n\n<sub>\[Follow the run\]\((\S+?\/([^/\s]+\/[^/\s]+)\/actions\/runs\/(\d+)[^)\s]*)\)<\/sub>\s*$/;
const MARKER = /<!-- issue-agent-placeholder \{[^}]*\} -->\n/;

// The placeholders on the thread of runs that have ended: nothing will ever write them. Only a
// run GitHub says is completed counts, so one that cannot be read is left as it is.
async function closeLost({ github, runs, context, core, number }) {
  const { owner, repo } = context.repo;
  const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
  for (const c of comments) {
    const found = c.user?.type === 'Bot' && isAgent(c.body) && SPINNING.exec(c.body);
    if (!found) continue;
    const [spinning, url, of, id] = found;
    const runId = Number(id);
    // this run's own: another job of it may be writing
    if (runId === context.runId || of.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) continue;
    try {
      const { data } = await runs.rest.actions.getWorkflowRun({ owner, repo, run_id: runId });
      if (data.status !== 'completed') continue;
      const note = failure({ runUrl: url }).split('\n').slice(1).join('\n');
      const body = c.body.replace(MARKER, '').replace(spinning, () => note);
      await github.rest.issues.updateComment({ owner, repo, comment_id: c.id, body });
      core.info(`comment ${c.id}: run ${runId} ended without writing it`);
    } catch (e) {
      core.warning(`the placeholder of run ${runId} was left: ${e.message}`);
    }
  }
}

function runUrlOf(env) {
  return env.INPUT_RUN_URL || `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
}

async function start({ github, runs = github, context, core, env = process.env }) {
  const number = Number(env.INPUT_NUMBER);
  if (!number) throw new Error('no issue or pull request: give `number`');
  // an old spinner is no reason for this turn not to answer
  try {
    await closeLost({ github, runs, context, core, number });
  } catch (e) {
    core.warning(`earlier placeholders were not looked for: ${e.message}`);
  }
  const runUrl = runUrlOf(env);
  const live = env.INPUT_LIVE !== 'false';
  const body = placeholder({ prompt: env.INPUT_PROMPT, runUrl, runId: live ? context.runId : 0 });
  const { data } = await github.rest.issues.createComment({ ...context.repo, issue_number: number, body });
  const dir = parts.dirOf(env, number);
  parts.open(dir, { comment_id: data.id, number, run_url: runUrl });
  core.saveState('dir', dir);
  core.setOutput('comment_id', String(data.id));
  core.setOutput('number', String(number));
}

// the end of the job: a comment comment/end did not write never keeps its spinner
async function post({ github, context, core, env = process.env }) {
  const dir = env.STATE_dir;
  if (!dir) return;
  if (parts.isFinal(dir)) return core.info('comment/end wrote the comment');
  const info = parts.commentOf(dir);
  if (!info) return;
  const body = failureBody({ prompt: env.INPUT_PROMPT, texts: parts.partsOf(dir), asks: asksOf(dir), runUrl: info.run_url, seen: parts.seenOf(dir) });
  const data = await write({ github, context, number: info.number, known: info.comment_id, body });
  await beside.write({ github, context, core, dir, number: info.number });
  core.warning(`comment/end did not run: comment ${data.id} says so`);
}

// the placeholder, wherever it is now; already gone is fine
async function remove({ github, context, number, known }) {
  const id = await locate({ github, context, number, known });
  try {
    if (id) await github.rest.issues.deleteComment({ ...context.repo, comment_id: id });
  } catch (e) {
    if (e.status !== 404) throw e;
  }
}

// the answer first; what goes beside it is written whatever became of the answer
async function end({ github, context, core, env = process.env }) {
  const number = Number(env.INPUT_NUMBER);
  const dir = parts.dirOf(env, number);
  try {
    await answerWith({ github, context, core, env, number, dir });
  } finally {
    await beside.write({ github, context, core, dir, number });
  }
}

async function answerWith({ github, context, core, env, number, dir }) {
  const info = parts.commentOf(dir);
  if (!info) throw new Error(`no comment/start for #${number} in this job`);
  if (parts.isFinal(dir)) throw new Error(`the comment on #${number} is already written`);
  const known = Number(env.INPUT_COMMENT_ID) || info.comment_id;
  // what the workflow adds after the steps' parts
  const texts = [...parts.partsOf(dir), ...[(env.INPUT_APPEND || '').trim()].filter(Boolean)];
  core.setOutput('review_id', '');
  const given = lines.fromInput(env.INPUT_REVIEW, core);
  // nothing was said: no answer, and no spinner left behind
  if (!texts.length && !given.length) {
    await remove({ github, context, number, known });
    parts.finalize(dir, 0);
    core.setOutput('comment_id', '');
    return core.info('no step left a part: the placeholder is gone');
  }
  const seen = parts.seenOf(dir);
  // the open questions and the boxes close the answer whichever way it goes out: a tick is an
  // edit of that post
  const asks = asksOf(dir);
  const bodyWith = (extra) => answerBody({ texts: [...texts, extra, ...asks].filter(Boolean), runUrl: info.run_url, seen });
  let said = parts.linesOf(dir);
  if (given.length) {
    said = lines.join(said, await lines.place({ github, context, core, number, comments: given, sha: (env.INPUT_REVIEW_SHA || '').trim() }));
  }
  if (said?.inline.length) {
    const review = await lines.postReview({ github, context, core, number, lines: said, bodyWith });
    if (review) {
      await remove({ github, context, number, known });
      parts.finalize(dir, 0);
      core.setOutput('comment_id', '');
      core.setOutput('review_id', String(review.id));
      return core.info(`review ${review.id}: ${texts.length} part(s), ${said.inline.length} line comment(s)`);
    }
  }
  // no review: any line comments are listed in the comment
  const body = bodyWith(said ? lines.inBody(said, true) : '');
  const data = await write({ github, context, number, known, body });
  parts.finalize(dir, data.id);
  core.setOutput('comment_id', String(data.id));
  core.info(`comment ${data.id}: ${texts.length} part(s)`);
}

// what is learned only after the answer went out (the commit of its changes refused, say) goes
// on top of it, where it is read before what it corrects. An edit, so ticks and markers stay.
async function amend({ github, context, env = process.env }) {
  const note = (env.INPUT_NOTE || '').trim();
  if (!note) return;
  const number = Number(env.INPUT_NUMBER);
  const comment_id = Number(env.INPUT_COMMENT_ID) || 0;
  const review_id = Number(env.INPUT_REVIEW_ID) || 0;
  const under = (body) => (body.startsWith(`${TAG}\n`) ? `${TAG}\n${note}\n\n${body.slice(TAG.length + 1)}` : `${note}\n\n${body}`);
  if (review_id) {
    const at = { ...context.repo, pull_number: number, review_id };
    const { data } = await github.rest.pulls.getReview(at);
    await github.rest.pulls.updateReview({ ...at, body: under(data.body || '') });
    return;
  }
  if (comment_id) {
    const at = { ...context.repo, comment_id };
    const { data } = await github.rest.issues.getComment(at);
    await github.rest.issues.updateComment({ ...at, body: under(data.body || '') });
    return;
  }
  await github.rest.issues.createComment({ ...context.repo, issue_number: number, body: `${TAG}\n${note}` });
}

module.exports = { answerBody, failureBody, locate, write, start, post, end, amend };
