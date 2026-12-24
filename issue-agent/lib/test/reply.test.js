const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const reply = require('../reply');
const proposal = require('../proposal');
const fake = require('./fake');

const user = (text) => ({ type: 'user', message: { content: [{ type: 'text', text }] } });
const toolResult = () => ({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } });
const text = (t, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'text', text: t }] } });
const tool = (name, input = {}) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const result = { type: 'result', num_turns: 3, total_cost_usd: 0.25, permission_denials: [{}] };

test('the reply is the text before StructuredOutput, not the narration or the filler after', () => {
  const run = [
    { type: 'system', subtype: 'init' },
    user('Use ffmpeg.'),
    text('Let me look at the recorder.'),
    tool('Read'),
    toolResult(),
    text('Yes: the node image already ships ffmpeg.'),
    tool('StructuredOutput', { phase: 'questions' }),
    toolResult(),
    text('No response requested.'),
    result,
  ];
  assert.equal(reply.extractReply(run), 'Yes: the node image already ships ffmpeg.');
});

test('without a schema the reply is the final text', () => {
  assert.equal(reply.extractReply([user('Hi'), tool('Read'), toolResult(), text('One.'), text('Two.'), result]), 'One.\n\nTwo.');
});

test('a subagent\'s text is never the reply', () => {
  assert.equal(reply.extractReply([user('Hi'), text('Mine.'), text('Subagent says.', 'toolu_1'), tool('StructuredOutput')]), 'Mine.');
});

test('no text is an empty reply', () => {
  assert.equal(reply.extractReply([user('Hi'), tool('StructuredOutput')]), '');
});

test('stats come from the result message', () => {
  assert.deepEqual(reply.stats([user('x'), result]), { turns: 3, cost: 0.25, denials: 1 });
  assert.deepEqual(reply.stats([]), { turns: 0, cost: 0, denials: 0 });
});

test('run reads the execution file into outputs', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reply-')), 'claude-execution-output.json');
  fs.writeFileSync(file, JSON.stringify([user('Hi'), text('Hello.'), result]));
  process.env.EXECUTION_FILE = file;
  const core = fake.core();
  await reply.run({ core });
  assert.equal(core.outputs.reply, 'Hello.');
  assert.equal(core.outputs.turns, '3');
});

test('the structured output goes to a file, and the path to an output', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-'));
  const file = path.join(tmp, 'claude-execution-output.json');
  fs.writeFileSync(file, JSON.stringify([user('Hi'), text('Hello.'), { ...result, structured_output: { spec: '# S\n' } }]));
  Object.assign(process.env, { EXECUTION_FILE: file, RUNNER_TEMP: tmp });
  const core = fake.core();
  await reply.run({ core });
  assert.equal(core.outputs.structured_file, path.join(tmp, 'issue-agent-structured.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(core.outputs.structured_file, 'utf8')), { spec: '# S\n' });
});

test('without structured output the file output is empty', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-'));
  const file = path.join(tmp, 'e.json');
  fs.writeFileSync(file, JSON.stringify([user('Hi'), text('Hello.'), result]));
  Object.assign(process.env, { EXECUTION_FILE: file, RUNNER_TEMP: tmp });
  const core = fake.core();
  await reply.run({ core });
  assert.equal(core.outputs.structured_file, '');
});

test('no reply fails the step, so nothing after it runs', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-'));
  const file = path.join(tmp, 'e.json');
  fs.writeFileSync(file, JSON.stringify([user('Hi'), tool('StructuredOutput'), result]));
  Object.assign(process.env, { EXECUTION_FILE: file, RUNNER_TEMP: tmp });
  const core = fake.core();
  await reply.run({ core });
  assert.deepEqual(core.failures, ['the agent wrote no reply']);
});

test('the structured reply wins; the message text covers a run without one', () => {
  assert.equal(reply.pick('Writing the plan now.', { reply: 'Plan round 1 is up.' }), 'Plan round 1 is up.');
  assert.equal(reply.pick('Hello.', null), 'Hello.');
  assert.equal(reply.pick('Hello.', { reply: '  ' }), 'Hello.');
  assert.equal(reply.pick('', { reply: 'From the field.' }), 'From the field.');
  assert.equal(reply.pick('', {}), '');
});

test('run falls back to the structured reply, from the result message', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reply-')), 'claude-execution-output.json');
  fs.writeFileSync(file, JSON.stringify([user('Hi'), tool('StructuredOutput', { reply: 'Spec round 2 is up.' }), { ...result, structured_output: { reply: 'Spec round 2 is up.', spec: '# S' } }]));
  process.env.EXECUTION_FILE = file;
  process.env.RUNNER_TEMP = path.dirname(file);
  const core = fake.core();
  await reply.run({ core });
  assert.equal(core.outputs.reply, 'Spec round 2 is up.');
  assert.deepEqual(core.failures, []);
});

// the reply `run` gives for an output, and what it was asked to say
async function replyFor(output, said = 'Here is the split.') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-'));
  const file = path.join(tmp, 'e.json');
  fs.writeFileSync(file, JSON.stringify([user('Hi'), { ...result, structured_output: { reply: said, output } }]));
  Object.assign(process.env, { EXECUTION_FILE: file, RUNNER_TEMP: tmp });
  const core = fake.core();
  await reply.run({ core });
  return core;
}

const SUB_ISSUES = [{ type: 'Feature', title: 'The reader', why: 'It merges on its own.' }];

test('an output without boxes: its sub_issues close the reply as a proposal', async () => {
  const core = await replyFor({ sub_issues: SUB_ISSUES });
  assert.equal(core.outputs.reply, `Here is the split.\n\n${proposal.render(SUB_ISSUES)}`);
});

test('an output with boxes, even none, draws no proposal: its boxes are comment.js\'s', async () => {
  for (const boxes of [[], [{ kind: 'acceptance' }]]) {
    const core = await replyFor({ sub_issues: SUB_ISSUES, boxes });
    assert.equal(core.outputs.reply, 'Here is the split.');
  }
});

test('a ready output of an approving task with sub_issues and no boxes proposes them: nothing approves it', async () => {
  process.env.APPROVES = 'true';
  const core = await replyFor({ status: 'ready', sub_issues: SUB_ISSUES });
  delete process.env.APPROVES;
  assert.equal(core.outputs.reply, `Here is the split.\n\n${proposal.render(SUB_ISSUES)}`);
});

test('boxes are no reply: a turn that said nothing still fails', async () => {
  const core = await replyFor({ boxes: [{ kind: 'acceptance' }] }, '');
  assert.deepEqual(core.failures, ['the agent wrote no reply']);
});

test('a task line the agent wrote is a plain list item: only a box the flow draws can be ticked', () => {
  const said = 'Approve the plan.\n\n- [ ] Approve this plan\n  * [x] built\n> - [X] quoted\n1. [ ] first\n- [a link](x)\nUse `- [ ]` for a box.';
  assert.equal(reply.plain(said), 'Approve the plan.\n\n- Approve this plan\n  * built\n> - quoted\n1. first\n- [a link](x)\nUse `- [ ]` for a box.');
});

test('a fenced block is shown as written, so its task lines stay', () => {
  const said = '```diff\n- [ ] old\n```\n~~~~\n```\n- [ ] still inside\n~~~~\n- [ ] after';
  assert.equal(reply.plain(said), '```diff\n- [ ] old\n```\n~~~~\n```\n- [ ] still inside\n~~~~\n- after');
});

test('run unticks the agent\'s reply and leaves the sub-issue boxes drawn under it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-'));
  const file = path.join(tmp, 'e.json');
  const structured_output = { reply: '- [ ] Approve this plan', output: { sub_issues: [{ type: 'Bug', title: 'B' }] } };
  fs.writeFileSync(file, JSON.stringify([user('Hi'), { ...result, structured_output }]));
  Object.assign(process.env, { EXECUTION_FILE: file, RUNNER_TEMP: tmp });
  const core = fake.core();
  await reply.run({ core });
  assert.ok(core.outputs.reply.startsWith('- Approve this plan\n\n**Sub-issues**'));
  assert.ok(core.outputs.reply.includes('\n- [ ] 🐛 Bug: B'));
});
