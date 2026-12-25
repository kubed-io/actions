// A turn's result, left for the runner to hand off after every turn, a failed one too, so the
// process that dispatched it hears how it ended. The output comes from issue-agent's structured
// file, never an env var: a document outgrows one.
//
// The action knows no network: it writes one JSON object to the file RUNNER_HANDOFF names, and
// where that goes is the runner's business. Nothing here fails the job.

const fs = require('fs');

// the runner hands off nothing larger, so the output is dropped and its size said instead
const LIMIT = 256 * 1024;

// GitHub's names are case-insensitive: one agent has one address however it was typed, all lower case
const addressOf = (repository, name) => `${repository.split('/').pop()}/${name}`.toLowerCase();

const whole = (value) => (/^[1-9][0-9]*$/.test(String(value ?? '').trim()) ? Number(value) : null);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// a commit by its full name: a branch or a short name could be another commit by the time it is read
const commit = (value) => (/^[0-9a-f]{40}$/.test(String(value ?? '').trim()) ? String(value).trim() : null);

function outputOf(file) {
  if (!file) return null;
  try {
    const structured = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(structured) && isObject(structured.output) ? structured.output : null;
  } catch {
    return null;
  }
}

// issue-agent's own word counts only when the step around it also succeeded
function conclusionOf(outcome, conclusion) {
  if (outcome === 'cancelled') return 'cancelled';
  return outcome === 'success' && conclusion === 'success' ? 'success' : 'failure';
}

// `pr`, `sha` and `refused` are keys only when given: a turn with no pull request writes the object it always did.
// A turn whose commit alone was refused has said something: its output goes with the reason, and the
// conclusion stays the failure it is, for a reader that goes by that
function bodyOf({ repo, agent, number, address, context, turn, conclusion, outcome, refused, sessionId, commentId, pr, sha, file }) {
  const n = whole(number);
  const ended = conclusionOf(outcome, conclusion);
  const pull = whole(pr);
  const head = commit(sha);
  const why = ended === 'failure' && conclusion === 'success' ? String(refused ?? '').trim() : '';
  return {
    agent,
    number: n,
    address: address || addressOf(repo, n ? `${agent}-${n}` : agent),
    context,
    turn: String(turn ?? ''),
    conclusion: ended,
    session_id: sessionId || '',
    comment_id: whole(commentId),
    ...(pull ? { pr: pull } : {}),
    ...(head ? { sha: head } : {}),
    ...(why ? { refused: why } : {}),
    output: ended === 'success' || why ? outputOf(file) : null,
  };
}

function sized(body, core) {
  const length = Buffer.byteLength(JSON.stringify(body), 'utf8');
  if (length <= LIMIT) return body;
  core.warning(`the output makes the object ${length} bytes, over 256 KiB: it is written without it`);
  return { ...body, output: null, oversize: length };
}

async function run({ core, context, env = process.env }) {
  try {
    const file = (env.RUNNER_HANDOFF || '').trim();
    if (!file) return core.info('no RUNNER_HANDOFF: this runner hands nothing off, so nothing is written');
    const { owner, repo } = context.repo;
    const body = sized(bodyOf({
      repo: `${owner}/${repo}`,
      agent: (env.AGENT || '').trim(),
      number: env.NUMBER,
      address: (env.ADDRESS || '').trim(),
      context: env.CONTEXT || '',
      turn: (env.TURN || '').trim(),
      conclusion: (env.CONCLUSION || '').trim(),
      outcome: (env.OUTCOME || '').trim(),
      refused: env.REFUSED,
      sessionId: (env.SESSION_ID || '').trim(),
      commentId: env.COMMENT_ID,
      pr: env.PR,
      sha: env.SHA,
      file: (env.STRUCTURED_FILE || '').trim(),
    }), core);
    fs.writeFileSync(file, JSON.stringify(body));
    core.info(`${body.conclusion} of ${body.address} left for the runner${body.output ? ', with its output' : ''}`);
  } catch (err) {
    core.warning(`the output was not written: ${err.message}`);
  }
}

module.exports = { bodyOf, sized, run };
