// A turn's result for the agent-flow gate, sent after every turn, a failed one too, so the
// process that dispatched it hears how it ended. The output comes from issue-agent's structured
// file, never an env var: a document outgrows one.
//
// One try: the gate publishes what it takes, so a second POST could publish the output twice.
// Nothing here fails the job; a turn that ran is not undone by a gate that did not answer.

const fs = require('fs');

const TIMEOUT = 10000;
// the gate refuses a larger body, so the output is dropped and its size said instead
const LIMIT = 256 * 1024;

// GitHub's names are case-insensitive: one agent has one address however it was typed
const addressOf = (repository, name) => `${repository.split('/').pop().toLowerCase()}/${name}`;

const whole = (value) => (/^[1-9][0-9]*$/.test(String(value ?? '').trim()) ? Number(value) : null);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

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

function bodyOf({ repo, runId, runAttempt, agent, number, address, context, turn, conclusion, outcome, sessionId, commentId, file }) {
  const n = whole(number);
  const ended = conclusionOf(outcome, conclusion);
  return {
    type: 'output',
    repo,
    run_id: runId,
    run_attempt: runAttempt,
    agent,
    number: n,
    address: address || addressOf(repo, n ? `${agent}-${n}` : agent),
    context,
    turn: String(turn ?? ''),
    conclusion: ended,
    session_id: sessionId || '',
    comment_id: whole(commentId),
    output: ended === 'success' ? outputOf(file) : null,
  };
}

function sized(body, core) {
  const length = Buffer.byteLength(JSON.stringify(body), 'utf8');
  if (length <= LIMIT) return body;
  core.warning(`the output makes the body ${length} bytes, over 256 KiB: it is sent without it`);
  return { ...body, output: null, oversize: length };
}

async function run({ core, context, fetch = globalThis.fetch, env = process.env, timeout = TIMEOUT }) {
  try {
    const { owner, repo } = context.repo;
    const body = sized(bodyOf({
      repo: `${owner}/${repo}`,
      runId: Number(context.runId) || 0,
      runAttempt: Number(env.GITHUB_RUN_ATTEMPT) || 1,
      agent: (env.AGENT || '').trim(),
      number: env.NUMBER,
      address: (env.ADDRESS || '').trim(),
      context: env.CONTEXT || '',
      turn: (env.TURN || '').trim(),
      conclusion: (env.CONCLUSION || '').trim(),
      outcome: (env.OUTCOME || '').trim(),
      sessionId: (env.SESSION_ID || '').trim(),
      commentId: env.COMMENT_ID,
      file: (env.STRUCTURED_FILE || '').trim(),
    }), core);
    if (!env.AGENT_FLOW_GATE_URL || !env.AGENT_FLOW_N8N_TOKEN) {
      return core.warning(`no AGENT_FLOW_GATE_URL or AGENT_FLOW_N8N_TOKEN: the ${body.conclusion} of ${body.address} is not sent`);
    }
    let res;
    try {
      res = await fetch(env.AGENT_FLOW_GATE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-agent-flow-token': env.AGENT_FLOW_N8N_TOKEN },
        body: JSON.stringify(body),
        // a followed redirect would carry the token header to another host
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
    } catch (err) {
      return core.warning(`the output of ${body.address} was not sent: ${err.message}`);
    }
    if (!res.ok) return core.warning(`the gate answered the output of ${body.address} with ${res.status}: it may not act on it`);
    core.setOutput('sent', 'output');
    core.info(`${body.conclusion} of ${body.address} sent${body.output ? ', with its output' : ''}`);
  } catch (err) {
    core.warning(`the output was not sent: ${err.message}`);
  }
}

module.exports = { bodyOf, sized, run, TIMEOUT };
