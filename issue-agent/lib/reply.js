// Reads claude-code-action's execution_file (every Agent SDK message of the run) for the
// structured output (the envelope: reply, notes, and the rest) and the run's numbers.
// The reply is the envelope's `reply`; the run's last message text covers a run whose
// structured output never came, so a failure still says something.

const fs = require('fs');
const { render } = require('./proposal');
const { boxesOf } = require('./boxes');
const path = require('path');

function extractReply(messages) {
  let texts = [];
  for (const m of messages) {
    if (m.parent_tool_use_id) continue;
    if (m.type === 'user') {
      texts = [];
      continue;
    }
    if (m.type !== 'assistant') continue;
    for (const block of m.message?.content || []) {
      if (block.type === 'text' && block.text.trim()) texts.push(block.text.trim());
      if (block.type !== 'tool_use') continue;
      if (block.name === 'StructuredOutput') return texts.join('\n\n');
      texts = [];
    }
  }
  return texts.join('\n\n');
}

function stats(messages) {
  const result = [...messages].reverse().find((m) => m.type === 'result') || {};
  return {
    turns: result.num_turns ?? 0,
    denials: (result.permission_denials || []).length,
  };
}

// What the turn spent and what its session has by now, in USD. The result says the session's
// total alone, and a resumed or forked session starts from `before`, so the turn is the rest,
// a compaction before it included. A total under `before` is of a session that began at zero.
function costOf(messages, before) {
  const result = [...messages].reverse().find((m) => m.type === 'result') || {};
  const session = result.total_cost_usd ?? 0;
  const start = Number(before) || 0;
  const usd = (n) => Number(n.toFixed(7));
  return { turn: usd(session >= start ? session - start : session), session: usd(session) };
}

// the result message's structured output, as a file: a document outgrows an env var
function structuredOf(messages) {
  const result = [...messages].reverse().find((m) => m.type === 'result');
  return result?.structured_output ?? null;
}

// Only a box the flow draws can be ticked: a task line the agent wrote itself would look like
// one and do nothing, so it is posted as a plain list item. A fenced block renders as written.
function plain(text) {
  let fence = '';
  return text.split('\n').map((line) => {
    const [, mark, rest] = /^[\s>]*(`{3,}|~{3,})(.*)$/.exec(line) || [];
    if (fence) {
      if (mark && mark[0] === fence[0] && mark.length >= fence.length && !rest.trim()) fence = '';
      return line;
    }
    if (mark) {
      fence = mark;
      return line;
    }
    return line.replace(/^([\s>]*(?:(?:[-*+]|\d+[.)])\s+)+)\[[ xX]\]\s+/, '$1');
  }).join('\n');
}

// the envelope's reply when there is one; the message text otherwise
function pick(text, structured) {
  if (typeof structured?.reply === 'string' && structured.reply.trim()) return structured.reply;
  return text;
}

async function run({ core }) {
  const file = process.env.EXECUTION_FILE;
  const messages = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const { turns, denials } = stats(messages);
  const cost = costOf(messages, process.env.COST_BEFORE);
  const structured = structuredOf(messages);
  // the sub-issues it suggests close the reply, as boxes Dr K ticks (proposal.js); an output with
  // `boxes` has them drawn with those, by comment.js
  const proposed = boxesOf(structured?.output, process.env.APPROVES === 'true') ? '' : render(structured?.output?.sub_issues);
  const said = plain(pick(extractReply(messages), structured));
  const text = proposed && said.trim() ? `${said.trimEnd()}\n\n${proposed}` : said;
  let structuredFile = '';
  if (structured !== null) {
    structuredFile = path.join(process.env.RUNNER_TEMP, 'issue-agent-structured.json');
    fs.writeFileSync(structuredFile, JSON.stringify(structured));
  }
  core.setOutput('structured_file', structuredFile);
  core.setOutput('structured', structured === null ? '' : JSON.stringify(structured));
  core.setOutput('output', structured?.output === undefined ? '' : JSON.stringify(structured.output));
  core.setOutput('reply', text);
  core.setOutput('turns', String(turns));
  core.setOutput('cost', String(cost.turn));
  core.setOutput('denials', String(denials));
  // nothing was said, so nothing may be written, published or posted on its behalf
  if (!text.trim()) core.setFailed('the agent wrote no reply');
  core.info(`reply ${text.length} chars · ${turns} turns · $${cost.turn} · session total $${cost.session} · ${denials} denials`);
}

module.exports = { extractReply, stats, costOf, structuredOf, pick, plain, run };
