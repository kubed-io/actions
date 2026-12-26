const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const setup = require('../setup');
const fake = require('./fake');

test('uuid5 matches Python\'s uuid.uuid5(NAMESPACE_URL, …)', () => {
  assert.equal(setup.uuid5('https://github.com/kubed-io/selenium-flow#issue-12'), '4e30b23f-1248-53b0-99c6-461b0a67dacd');
  assert.equal(setup.uuid5('https://github.com/kubed-io/selenium-flow#pr-40'), 'd846c6e7-cc42-5db5-8b1b-83e5b158ea31');
});

test('q quotes for a shell split', () => {
  assert.equal(setup.q("it's"), `'it'\\''s'`);
});

test('the guide lists only what exists', () => {
  const g = setup.guide((p) => ['README.md', 'wiki'].includes(p));
  assert.ok(g.includes('- `README.md`: what this repository is'));
  assert.ok(g.includes('- `wiki`:'));
  assert.ok(!g.includes('CONTRIBUTING'));
  assert.equal(setup.guide(() => false), '');
});

test('AGENTS.md is appended only when CLAUDE.md does not load it', () => {
  const files = (map) => (p) => (p in map ? map[p] : null);
  assert.ok(setup.agentsFallback(files({ 'AGENTS.md': 'Rules.' })).includes('Rules.'));
  assert.equal(setup.agentsFallback(files({ 'AGENTS.md': 'Rules.', 'CLAUDE.md': '@AGENTS.md\n' })), '');
  assert.equal(setup.agentsFallback(files({})), '');
});

const AGENT = `---
name: plan
description: Writes the plan of record.
tools: Read, Glob, Grep, Write
disallowedTools:
  - Bash
model: opus
maxTurns: 80
---
You write this pull request's plan.
`;

test('an agent file becomes one --agents entry: frontmatter fields, the body as its prompt', () => {
  const parsed = setup.parseAgent(AGENT, 'fallback');
  assert.equal(parsed.name, 'plan');
  assert.deepEqual(setup.toAgent(parsed), {
    plan: {
      description: 'Writes the plan of record.',
      tools: ['Read', 'Glob', 'Grep', 'Write'],
      disallowedTools: ['Bash'],
      model: 'opus',
      maxTurns: 80,
      prompt: "You write this pull request's plan.",
    },
  });
  assert.deepEqual(setup.toAgent(setup.parseAgent('Just a prompt.', 'info')), { info: { prompt: 'Just a prompt.', description: 'info' } });
});

test('the envelope: reply and notes always; the toggles add theirs; the output schema is output', () => {
  const bare = setup.envelope({});
  assert.deepEqual(bare.required, ['reply', 'notes']);
  assert.deepEqual(Object.keys(bare.properties), ['reply', 'notes']);
  assert.equal(bare.additionalProperties, false);

  const outputSchema = { type: 'object', properties: { commit_message: { $ref: '#/$defs/msg' } }, required: ['commit_message'], $defs: { msg: { type: 'string' } } };
  const full = setup.envelope({ outputSchema, threads: true });
  assert.deepEqual(Object.keys(full.properties), ['reply', 'notes', 'threads', 'output']);
  assert.deepEqual(full.required, ['reply', 'notes', 'output']);
  // the output schema's $defs move to the root, where its #/$defs references point
  assert.deepEqual(full.$defs, { msg: { type: 'string' } });
  assert.equal(full.properties.output.$defs, undefined);

  const optional = setup.envelope({ outputSchema: { type: 'object', properties: { x: { type: 'string' } } } });
  assert.deepEqual(optional.required, ['reply', 'notes']);
});

// a task that answers the review threads in its own output, as the runner's `fix` does
const OWN_THREADS = { type: 'array', description: 'The task\'s own.', items: { type: 'object', properties: { id: { type: 'string' }, reply: { type: 'string' }, resolve: { type: 'boolean' } }, required: ['id', 'reply', 'resolve'] } };
const FIX = { type: 'object', additionalProperties: false, properties: { commit_message: { type: 'string' }, threads: OWN_THREADS }, required: ['commit_message', 'threads'] };

test('the envelope: a task with `threads` of its own gets no second one beside its output', () => {
  const own = setup.envelope({ outputSchema: FIX, threads: true });
  assert.deepEqual(Object.keys(own.properties), ['reply', 'notes', 'output']);
  assert.deepEqual(own.properties.output.properties.threads, OWN_THREADS);
  assert.deepEqual(own.required, ['reply', 'notes', 'output']);
  // threads off: the task's own stays the task's
  assert.deepEqual(Object.keys(setup.envelope({ outputSchema: FIX, threads: false }).properties), ['reply', 'notes', 'output']);
  // a schema that only mentions the word elsewhere has none of its own
  const other = { type: 'object', properties: { summary: { type: 'string', description: 'threads' } }, required: ['threads'] };
  assert.deepEqual(Object.keys(setup.envelope({ outputSchema: other, threads: true }).properties), ['reply', 'notes', 'threads', 'output']);
});

test('flags: the agent, schema, MCP servers and their resource tools, overrides, session', () => {
  const args = setup.flags({
    agentsFile: '/t/agents.json', agent: 'plan', schema: '{"type":"object"}', mcpFile: '/t/mcp.json', mcpServers: ['kb'],
    over: { model: 'sonnet', maxTurns: '5', permissionMode: 'acceptEdits', allowed: ['Read'], disallowed: ['Bash'] },
    session: { id: 'u', title: "x's", resumed: false },
  });
  assert.equal(args, `--agents '/t/agents.json' --agent 'plan' --json-schema '{"type":"object"}' --mcp-config '/t/mcp.json' --model 'sonnet' --max-turns '5' --permission-mode 'acceptEdits' --allowedTools 'Read,mcp__kb,ListMcpResourcesTool,ReadMcpResourceTool' --disallowedTools 'Bash' --session-id u --name 'x'\\''s'`);
  assert.equal(setup.flags({ session: { id: 'u', resumed: true } }), '--resume u');
  assert.ok(setup.flags({ mcpFile: '/t/mcp.json', settingsFile: '/t/s.json' }).startsWith(`--mcp-config '/t/mcp.json' --settings '/t/s.json'`));
  // a name Claude Code finds itself: no --agents file
  assert.equal(setup.flags({ agent: 'info-agent' }), `--agent 'info-agent'`);
});

test('an agent that is a name passes through; a missing agent file is an error', async () => {
  const { github } = scene();
  process.env.AGENT = 'info-agent';
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(core.outputs.args.startsWith(`--agent 'info-agent'`));
  process.env.AGENT = '.issue/roles/claude/agents/nope.md';
  await assert.rejects(setup.run({ github, context: fake.context(), core: fake.core() }), /agent not found/);
});

// the --json-schema value, back out of its shell quoting
function schemaOf(args) {
  const m = /--json-schema '((?:[^']|'\\'')*)'/.exec(args);
  return JSON.parse(m[1].replace(/'\\''/g, "'"));
}

function scene({ pr = false } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-'));
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-'));
  fs.mkdirSync(path.join(ws, '.issue/roles/claude/agents'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.issue/roles/claude/agents/plan.md'), AGENT);
  fs.writeFileSync(path.join(ws, '.issue/roles/claude/agents/plan.schema.json'), '{"type":"object","properties":{"commit_message":{"type":"string"}},"required":["commit_message"]}');
  fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'House rules.');
  const id = setup.uuid5('https://github.com/kubed-io/selenium-flow#pr-81');
  fs.mkdirSync(path.join(cfg, 'projects/-projects-kubed-io-selenium-flow'), { recursive: true });
  fs.writeFileSync(path.join(cfg, `projects/-projects-kubed-io-selenium-flow/${id}.jsonl`), '');
  Object.assign(process.env, {
    GITHUB_WORKSPACE: ws, RUNNER_TEMP: tmp, GITHUB_REPOSITORY: 'kubed-io/selenium-flow', CLAUDE_CONFIG_DIR: cfg,
    CLAUDE_CODE_PROJECT_DIR_NAME: '-projects-kubed-io-selenium-flow', NUMBER: '81',
    AGENT: '.issue/roles/claude/agents/plan.md', SCHEMA: '.issue/roles/claude/agents/plan.schema.json',
    APPEND_SYSTEM_PROMPT: 'In this job, plans go under docs/.', MCP_CONFIG: '{"mcpServers":{"kb":{"url":"${KB_URL}"}}}', KB_URL: 'https://kb',
    REVIEW: 'true', THREADS: '', MODEL: '', MAX_TURNS: '', PERMISSION_MODE: '', ALLOWED_TOOLS: '', DISALLOWED_TOOLS: '',
    SESSION_KEY: 'pr-81', SCRATCH_DIR: '.issue', LIVE_MESSAGES: '', SETTINGS: '', LANE: '', FORK_FROM: '',
  });
  for (const name of ['AGENT_FLOW_N8N_TOKEN', 'AGENT_FLOW_CALLBACK_URL', 'CLAUDE_MCP_PROFILES']) delete process.env[name];
  const github = fake.github({
    'issues.get': { number: 81, title: 'Flows tab', ...(pr ? { pull_request: {} } : {}) },
  });
  return { ws, tmp, id, github };
}

test('run: the agent file, the system prompt, the envelope on a PR, and a resumed session', async () => {
  const { tmp, id, github } = scene({ pr: true });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  const prompt = fs.readFileSync(core.outputs.system_prompt_file, 'utf8');
  assert.ok(prompt.startsWith('## Working in a GitHub issue or pull request'));
  assert.ok(prompt.indexOf('never commit') < prompt.indexOf('In this job, plans go under docs/.'));
  assert.ok(prompt.includes('House rules.'));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, 'issue-agent-agents.json'), 'utf8'))), ['plan']);
  assert.ok(core.outputs.args.includes(`--agent 'plan'`));
  const schema = schemaOf(core.outputs.args);
  assert.deepEqual(Object.keys(schema.properties), ['reply', 'notes', 'threads', 'output']);
  assert.equal(core.outputs.resumed, 'true');
  assert.ok(core.outputs.args.includes(`--resume ${id}`));
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'issue-agent-mcp.json'), 'utf8')).mcpServers.kb.url, 'https://kb');
});

test('run: where the thread answers are read from follows the task\'s schema, on a PR or its issue, with threads on', async () => {
  const from = async ({ pr, schema, threads = '' }) => {
    const { ws, github } = scene({ pr });
    if (schema) fs.writeFileSync(path.join(ws, '.issue/roles/claude/agents/plan.schema.json'), JSON.stringify(schema));
    process.env.THREADS = threads;
    const core = fake.core();
    await setup.run({ github, context: fake.context(), core });
    return { from: core.outputs.threads_from, keys: Object.keys(schemaOf(core.outputs.args).properties) };
  };
  assert.deepEqual(await from({ pr: true }), { from: '', keys: ['reply', 'notes', 'threads', 'output'] });
  assert.deepEqual(await from({ pr: true, schema: FIX }), { from: 'output', keys: ['reply', 'notes', 'output'] });
  assert.deepEqual(await from({ pr: true, schema: FIX, threads: 'false' }), { from: '', keys: ['reply', 'notes', 'output'] });
  // the turn that answers a review may run on the issue: its task gives the threads, the action asks for none
  assert.deepEqual(await from({ pr: false, schema: FIX }), { from: 'output', keys: ['reply', 'notes', 'output'] });
  assert.deepEqual(await from({ pr: false, schema: FIX, threads: 'false' }), { from: '', keys: ['reply', 'notes', 'output'] });
  assert.deepEqual(await from({ pr: false }), { from: '', keys: ['reply', 'notes', 'output'] });
});

test('the scratchpad is there for the agent, and the contract says it is kept', async () => {
  const { ws, github } = scene();
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(fs.statSync(path.join(ws, '.issue/scratch')).isDirectory());
  const prompt = fs.readFileSync(core.outputs.system_prompt_file, 'utf8');
  assert.ok(prompt.includes('- `scratch/`: yours. Anything you leave there is there next turn; never a secret.'));
});

test('run on an issue gives the agent none of the PR fields', async () => {
  const { github } = scene();
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  const schema = schemaOf(core.outputs.args);
  assert.deepEqual(Object.keys(schema.properties), ['reply', 'notes', 'output']);
});

test('approves says whether the schema the turn runs with offers acceptance', async () => {
  const offering = { type: 'object', properties: { boxes: { type: 'array', items: { anyOf: [{ type: 'object', properties: { kind: { const: 'acceptance' } } }] } } } };
  for (const [given, approves] of [[JSON.stringify(offering), 'true'], ['{"type":"object"}', 'false'], ['', 'false']]) {
    const { github } = scene();
    process.env.SCHEMA = given;
    const core = fake.core();
    await setup.run({ github, context: fake.context(), core });
    assert.equal(core.outputs.approves, approves, given);
  }
});

test('an issue with sub-issues, or of the type Epic, is approved by no box; a pull request\'s thread is no epic', async () => {
  const offering = { type: 'object', properties: { boxes: { type: 'array', items: { type: 'object', properties: { kind: { const: 'acceptance' } } } } } };
  const summary = (total) => ({ sub_issues_summary: { total } });
  for (const [thread, approves] of [[summary(2), 'false'], [summary(0), 'true'], [{ ...summary(2), pull_request: {} }, 'true'],
    [{ ...summary(0), type: { name: 'Epic' } }, 'false'], [{ ...summary(0), type: { name: 'Feature' } }, 'true'], [{ ...summary(0), type: null }, 'true']]) {
    scene();
    const github = fake.github({ 'issues.get': { title: 'T', ...thread } });
    process.env.SCHEMA = JSON.stringify(offering);
    const core = fake.core();
    await setup.run({ github, context: fake.context(), core });
    assert.equal(core.outputs.approves, approves, JSON.stringify(thread));
  }
});

test('a session key without a project dir name warns that resume is off', async () => {
  const { github } = scene();
  delete process.env.CLAUDE_CODE_PROJECT_DIR_NAME;
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(core.notices.some((m) => /cannot resume here/.test(m)));
  assert.equal(core.outputs.resumed, 'false');
});

function transcript(key) {
  const id = setup.uuid5(`https://github.com/kubed-io/selenium-flow#${key}`);
  fs.writeFileSync(path.join(process.env.CLAUDE_CONFIG_DIR, `projects/-projects-kubed-io-selenium-flow/${id}.jsonl`), '');
  return id;
}

test('forks when the session is new and fork_from has a transcript', async () => {
  const { github } = scene();
  const idP = transcript('issue-5');
  const idM = setup.uuid5('https://github.com/kubed-io/selenium-flow#issue-5/81');
  Object.assign(process.env, { SESSION_KEY: 'issue-5/81', FORK_FROM: 'issue-5' });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(core.outputs.args.includes(`--resume ${idP} --fork-session --session-id ${idM}`));
  assert.ok(core.outputs.args.includes('--name'));
  assert.equal(core.outputs.session_id, idM);
  assert.equal(core.outputs.resumed, 'false');
});

test('resumes its own session once it exists', async () => {
  const { github } = scene();
  transcript('issue-5');
  const idM = transcript('issue-5/81');
  Object.assign(process.env, { SESSION_KEY: 'issue-5/81', FORK_FROM: 'issue-5' });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(core.outputs.args.includes(`--resume ${idM}`));
  assert.ok(!core.outputs.args.includes('--fork-session'));
});

test('the cost a session starts with is the last its own transcript says: its own resumed, the parent\'s forked, none fresh', async () => {
  const { github } = scene();
  const said = (id, usd) => JSON.stringify({ type: 'cost-state', sessionId: id, totalCostUSD: usd });
  const before = async () => {
    const core = fake.core();
    await setup.run({ github, context: fake.context(), core });
    return core.outputs.cost_before;
  };
  Object.assign(process.env, { SESSION_KEY: 'issue-5/81', FORK_FROM: 'issue-5' });
  assert.equal(await before(), '');
  const idP = transcript('issue-5');
  assert.equal(await before(), '');
  const file = (id) => path.join(process.env.CLAUDE_CONFIG_DIR, `projects/-projects-kubed-io-selenium-flow/${id}.jsonl`);
  // one of another session, one that is quoted, and a last line cut short count for nothing
  fs.writeFileSync(file(idP), [said(idP, 1.5), said(idP, 2.5), said('other', 9), JSON.stringify({ type: 'user', message: said(idP, 8) }), said(idP, 7).slice(0, -3)].join('\n'));
  assert.equal(await before(), '2.5');
  const idM = transcript('issue-5/81');
  fs.writeFileSync(file(idM), said(idM, 3.25) + '\n');
  assert.equal(await before(), '3.25');
});

test('starts fresh when neither exists', async () => {
  const { github } = scene();
  const idM = setup.uuid5('https://github.com/kubed-io/selenium-flow#issue-5/81');
  Object.assign(process.env, { SESSION_KEY: 'issue-5/81', FORK_FROM: 'issue-5' });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(core.outputs.args.includes(`--session-id ${idM}`));
  assert.ok(!core.outputs.args.includes('--resume'));
  assert.ok(!core.outputs.args.includes('--fork-session'));
});

test('ignores fork_from when empty', async () => {
  const { github } = scene();
  transcript('issue-5');
  const idM = setup.uuid5('https://github.com/kubed-io/selenium-flow#issue-5/81');
  Object.assign(process.env, { SESSION_KEY: 'issue-5/81', FORK_FROM: '' });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  assert.ok(core.outputs.args.includes(`--session-id ${idM} --name`));
  assert.ok(!core.outputs.args.includes('--fork-session'));
});

test('the hook settings are the channel README\'s: hook.js on SessionStart, PostToolBatch, Stop and StopFailure', () => {
  const hook = [{ hooks: [{ type: 'command', command: 'bun /home/runner/channel/hook.js' }] }];
  // SessionStart: a turn that only answers has no other hook before its answer, so what waited
  // for it is handed over there. StopFailure: a turn the Claude limit stopped says so in its
  // ended (R-L12)
  assert.deepEqual(setup.hookSettings(), { hooks: { SessionStart: hook, PostToolBatch: hook, Stop: hook, StopFailure: hook } });
});

// the claude runner's env, with the channel's profile beside the others
function channel() {
  const profiles = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-'));
  fs.writeFileSync(path.join(profiles, 'channel.json'), JSON.stringify({ mcpServers: { 'agent-flow': { type: 'stdio', command: 'bun', args: ['/home/runner/channel/server.js'] } } }));
  Object.assign(process.env, { AGENT_FLOW_N8N_TOKEN: 't', AGENT_FLOW_CALLBACK_URL: 'http://n8n/cb', CLAUDE_MCP_PROFILES: profiles });
}

function allowedOf(args) {
  return /--allowedTools '([^']*)'/.exec(args)[1].split(',');
}

test('live: the channel joins the one MCP file, the hooks come as --settings, reply is allowed', async () => {
  const { tmp, github } = scene();
  channel();
  process.env.LIVE_MESSAGES = 'true';
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  const args = core.outputs.args;
  assert.equal(core.outputs.live, 'true');
  // claude-code-action keeps only the last of several --mcp-config files
  assert.equal(args.match(/--mcp-config /g).length, 1);
  const mcp = JSON.parse(fs.readFileSync(path.join(tmp, 'issue-agent-mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers), ['kb', 'agent-flow']);
  const settings = /--settings '([^']*)'/.exec(args)[1];
  assert.equal(settings, path.join(tmp, 'issue-agent-settings.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), setup.hookSettings());
  const allowed = allowedOf(args);
  assert.ok(allowed.includes('mcp__agent-flow__reply'));
  assert.ok(allowed.includes('mcp__kb'));
  assert.ok(!allowed.includes('mcp__agent-flow'));
});

test('live with no mcp: the MCP file is the channel alone', async () => {
  const { tmp, github } = scene();
  channel();
  Object.assign(process.env, { LIVE_MESSAGES: 'true', MCP_CONFIG: '' });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  const mcp = JSON.parse(fs.readFileSync(path.join(tmp, 'issue-agent-mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcp.mcpServers), ['agent-flow']);
  assert.deepEqual(allowedOf(core.outputs.args).filter((t) => t.startsWith('mcp__')), ['mcp__agent-flow__reply']);
});

async function runWith(env) {
  const { tmp, github } = scene();
  channel();
  for (const [k, v] of Object.entries(env)) {
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  return { core, tmp };
}

test('off, the channel in reach changes nothing: the args and MCP file of a runner without it', async () => {
  const bare = fake.core();
  const { tmp: bareTmp, github } = scene();
  await setup.run({ github, context: fake.context(), core: bare });
  const bareMcp = fs.readFileSync(path.join(bareTmp, 'issue-agent-mcp.json'), 'utf8');
  for (const value of ['', 'false']) {
    const { core, tmp } = await runWith({ LIVE_MESSAGES: value });
    assert.equal(core.outputs.args.replaceAll(tmp, bareTmp), bare.outputs.args);
    assert.equal(fs.readFileSync(path.join(tmp, 'issue-agent-mcp.json'), 'utf8'), bareMcp);
    assert.ok(!fs.existsSync(path.join(tmp, 'issue-agent-settings.json')));
    assert.equal(core.outputs.live, 'false');
    assert.deepEqual(core.notices, []);
  }
});

test('live with only the channel profile: no token, no URL, the channel is on', async () => {
  const { core } = await runWith({ LIVE_MESSAGES: 'true', AGENT_FLOW_N8N_TOKEN: null, AGENT_FLOW_CALLBACK_URL: null });
  assert.equal(core.outputs.live, 'true');
  assert.ok(core.outputs.args.includes('--settings'));
  assert.ok(core.outputs.args.includes('mcp__agent-flow__reply'));
  assert.deepEqual(core.notices, []);
});

test('on without the channel profile: a warning, and the turn runs as off', async () => {
  for (const missing of [{ CLAUDE_MCP_PROFILES: '/nowhere' }]) {
    const { core, tmp } = await runWith({ LIVE_MESSAGES: 'true', ...missing });
    assert.equal(core.outputs.live, 'false');
    assert.ok(!core.outputs.args.includes('--settings'));
    assert.ok(!core.outputs.args.includes('agent-flow'));
    assert.ok(!fs.existsSync(path.join(tmp, 'issue-agent-settings.json')));
    assert.equal(core.notices.length, 1);
    assert.match(core.notices[0], /live_messages/);
  }
});

// the channel says its lane on the live and ended callbacks (AGENT_FLOW_LANE): n8n keeps a
// renovate turn's record by repo, not by number
test('a lane goes to the live channel, and only to it', async () => {
  assert.equal((await runWith({ LIVE_MESSAGES: 'true', LANE: 'renovate' })).core.outputs.lane, 'renovate');
  assert.equal((await runWith({ LIVE_MESSAGES: 'true', LANE: '' })).core.outputs.lane, '');
  assert.equal((await runWith({ LIVE_MESSAGES: '', LANE: 'renovate' })).core.outputs.lane, '');
  assert.equal((await runWith({ LIVE_MESSAGES: 'true', LANE: 'renovate', CLAUDE_MCP_PROFILES: '/nowhere' })).core.outputs.lane, '');
});

test('a lane is one lowercase word', async () => {
  for (const lane of ['Renovate', 'a b', 'x"y', '-x']) {
    await assert.rejects(runWith({ LIVE_MESSAGES: 'true', LANE: lane }), /lane/);
  }
});

// a settings file's keys on the claude runner: the plugin to turn on and the agent to run
const ROLE = { agent: 'kubed-runner:plan', enabledPlugins: { 'kubed-runner@talent-show': true }, disableClaudeAiConnectors: true };

test('mergeSettings: the job\'s settings, with the channel\'s hooks added after its own', () => {
  const own = [{ hooks: [{ type: 'command', command: 'own' }] }];
  const merged = setup.mergeSettings({ ...ROLE, hooks: { Stop: own } }, setup.hookSettings());
  assert.equal(merged.agent, 'kubed-runner:plan');
  assert.deepEqual(merged.hooks.Stop, [...own, ...setup.hookSettings().hooks.Stop]);
  assert.deepEqual(merged.hooks.PostToolBatch, setup.hookSettings().hooks.PostToolBatch);
  assert.deepEqual(setup.mergeSettings(ROLE, null), ROLE);
  assert.deepEqual(setup.mergeSettings(null, setup.hookSettings()), setup.hookSettings());
  assert.equal(setup.mergeSettings(null, null), null);
});

test('settings, a file: passed as the one --settings file, unchanged', async () => {
  const { ws, tmp, github } = scene();
  fs.writeFileSync(path.join(ws, 'role-settings.json'), JSON.stringify(ROLE));
  Object.assign(process.env, { SETTINGS: 'role-settings.json', AGENT: '' });
  const core = fake.core();
  await setup.run({ github, context: fake.context(), core });
  const file = /--settings '([^']*)'/.exec(core.outputs.args)[1];
  assert.equal(file, path.join(tmp, 'issue-agent-settings.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), ROLE);
  assert.ok(!core.outputs.args.includes('--agent'));
});

test('settings with live messages: one file, the settings file\'s keys and the channel\'s hooks', async () => {
  const { tmp } = await runWith({ LIVE_MESSAGES: 'true', SETTINGS: JSON.stringify(ROLE) });
  const merged = JSON.parse(fs.readFileSync(path.join(tmp, 'issue-agent-settings.json'), 'utf8'));
  assert.deepEqual(merged, { ...ROLE, ...setup.hookSettings() });
});
