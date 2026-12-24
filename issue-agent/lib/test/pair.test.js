// issue-agent between comment/start and comment/end: the comment is theirs, so the answer
// becomes a part, and the run says where the comment is now.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const state = require('../state');
const thread = require('../thread');
const comment = require('../comment');
const { render, sectionOf, questionsOf } = require('../boxes');
const parts = require('../../../comment/lib/parts');
const fake = require('./fake');

const OWNER = { login: 'kferrone', id: 4399427, type: 'User' };
const APP = { login: 'kubed-io[bot]', id: 9, type: 'Bot' };
const RUN = 'https://run/7';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pair-'));
const c = (id, user, at, body) => ({ id, user, created_at: at, updated_at: at, body });
const placeholder = (id, at, runId = 7) => c(id, APP, at, `${state.TAG}\n${state.placeholderMarker(runId)}\nWorking on it…`);

test('each session reads its own marker from the trailing group; one before it never counts', () => {
  const plan = { key: 'plan', through: 't1', id: '1' };
  const code = { key: 'code', through: 't2', id: '2' };
  const one = `${state.TAG}\nDone.\n\n<sub>[Run](${RUN})</sub>\n${state.seenMarker(plan)}\n\n> [!WARNING]\n> **Not committed:** x.`;
  assert.deepEqual(state.readSeenFor(one, 'plan'), plan);
  assert.equal(state.readSeenFor(one, 'code'), null);
  const both = `${state.TAG}\nquoting ${state.seenMarker({ key: 'other', through: 't9', id: '9' })}\n\n<sub>[Run](${RUN})</sub>\n${state.seenMarker(plan)}\n${state.seenMarker(code)}`;
  assert.deepEqual(state.readSeenFor(both, 'code'), code);
  assert.deepEqual(state.readSeenFor(both, 'plan'), plan);
  assert.equal(state.readSeenFor(both, 'other'), null);
  const m = [thread.fromComment(c(5, APP, '2026-11-03T10:10:00Z', both))];
  assert.equal(thread.lastSeen(m, 'plan').through, 't1');
});

test('a second turn in the job: this run\'s placeholder is no message, and the first turn\'s answer counts as seen', async () => {
  const ws = tmp();
  const temp = tmp();
  const issue = { number: 12, title: 'T', body: 'Do it.', user: OWNER, created_at: '2026-11-03T10:00:00Z', labels: [] };
  const github = fake.github({
    'issues.get': issue,
    'issues.listComments': [c(20, OWNER, '2026-11-03T10:01:00Z', 'Plan it.'), placeholder(21, '2026-11-03T10:02:00Z'), placeholder(22, '2026-11-03T09:00:00Z', 6)],
  });
  const env = { GITHUB_WORKSPACE: ws, RUNNER_TEMP: temp, NUMBER: '12', PROMPT: '', TRUSTED_IDS: '4399427', TRUSTED_BOTS: '', SESSION_KEY: 'issue-12', SCRATCH_DIR: '.issue', RESUMED: 'true', COMMENT_ID: '21' };
  Object.assign(process.env, env);
  let core = fake.core();
  await thread.run({ github, context: fake.context({ runId: 7 }), core });
  assert.ok(core.outputs.prompt.includes('Plan it.'));
  const context = fs.readFileSync(path.join(ws, '.issue', 'context.md'), 'utf8');
  assert.equal(context.split('Working on it').length, 2, 'only the other run\'s placeholder is in the context');

  parts.addSeen(parts.dirOf(env, 12), { key: 'issue-12', through: core.outputs.through, id: core.outputs.through_id });
  core = fake.core();
  await thread.run({ github, context: fake.context({ runId: 7 }), core });
  assert.equal(core.outputs.prompt, '');
  for (const k of Object.keys(env)) delete process.env[k];
});

test('the answer is a part with its header, and its seen marker waits beside it', async () => {
  const temp = tmp();
  const env = { MODE: 'part', RUNNER_TEMP: temp, NUMBER: '12', COMMENT_ID: '21', LIVE: 'false', REPLY: 'Planned.\n', HEADER: '📄 Plan', PROMPT: '', SESSION_KEY: 'issue-12', THROUGH: 't', THROUGH_ID: '20', RUN_URL: RUN };
  Object.assign(process.env, env);
  const github = fake.github();
  await comment.run({ github, context: fake.context({ runId: 7 }), core: fake.core() });
  assert.equal(github.calls.length, 0);
  const dir = parts.dirOf(env, 12);
  assert.deepEqual(parts.partsOf(dir), ['📄 Plan\n\nPlanned.']);
  assert.deepEqual(parts.seenOf(dir).map(({ answered, ...s }) => s), [{ key: 'issue-12', through: 't', id: '20' }]);
  for (const k of Object.keys(env)) delete process.env[k];
});

test('the run ends saying where the comment is now: where n8n moved it, or comment/start\'s', async () => {
  const env = { MODE: 'where', NUMBER: '12', COMMENT_ID: '21' };
  Object.assign(process.env, env);
  let core = fake.core();
  await comment.run({ github: fake.github({ 'issues.listComments': [placeholder(21, '2026-11-03T10:02:00Z'), placeholder(30, '2026-11-03T10:05:00Z')] }), context: fake.context({ runId: 7 }), core });
  assert.equal(core.outputs.comment_id, '30');
  core = fake.core();
  await comment.run({ github: fake.github({ 'issues.listComments': new Error('down') }), context: fake.context({ runId: 7 }), core });
  assert.equal(core.outputs.comment_id, '21');
  assert.equal(core.notices.length, 1);
  for (const k of Object.keys(env)) delete process.env[k];
});

// the env of a turn that answered with this output
function answered(over, output) {
  const temp = tmp();
  const file = path.join(temp, 's.json');
  fs.writeFileSync(file, JSON.stringify({ reply: 'Planned.', output }));
  return { RUNNER_TEMP: temp, APPROVES: 'true', NUMBER: '12', COMMENT_ID: '21', LIVE: 'false', REPLY: 'Planned.', HEADER: '', PROMPT: '', SESSION_KEY: 'issue-12', THROUGH: 't', THROUGH_ID: '20', RUN_URL: RUN, STRUCTURED_FILE: file, ...over };
}

async function comments(env, github = fake.github()) {
  Object.assign(process.env, env);
  const core = fake.core();
  await comment.run({ github, context: fake.context({ runId: 7 }), core });
  for (const k of Object.keys(env)) delete process.env[k];
  return core;
}

const BOXES = [{ kind: 'acceptance' }];
const SUB_ISSUES = [{ type: 'Feature', title: 'The reader', why: 'It merges on its own.' }];

test('with comment/start the boxes are handed on beside the reply, not in it', async () => {
  const env = answered({ MODE: 'part' }, { status: 'ready', boxes: BOXES });
  await comments(env);
  const dir = parts.dirOf(env, 12);
  assert.deepEqual(parts.partsOf(dir), ['Planned.']);
  assert.equal(parts.boxesOf(dir), sectionOf({ status: 'ready', boxes: BOXES }, true));
  assert.ok(parts.boxesOf(dir).includes('- [ ] Approve this'));
});

test('without comment/start the boxes close the reply, above the run link', async () => {
  const github = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply' }, { boxes: [], sub_issues: SUB_ISSUES }), github);
  const { body } = github.calls[0].params;
  assert.ok(body.startsWith(`${state.TAG}\nPlanned.\n\n${sectionOf({ boxes: [], sub_issues: SUB_ISSUES })}\n\n<sub>[Run](${RUN})</sub>\n`));
  assert.equal(body.split('The reader —').length, 2, 'drawn once');
  assert.deepEqual(state.readSeenFor(body, 'issue-12'), { key: 'issue-12', through: 't', id: '20' });
});

test('an output with no boxes key leaves both ways as they were', async () => {
  const env = answered({ MODE: 'part' }, { sub_issues: SUB_ISSUES });
  await comments(env);
  assert.deepEqual(fs.readdirSync(parts.dirOf(env, 12)).sort(), ['parts', 'seen.json']);
  const github = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply' }, { sub_issues: SUB_ISSUES }), github);
  assert.ok(github.calls[0].params.body.includes(`Planned.\n\n<sub>[Run](${RUN})</sub>`));
});

test('an empty reply leaves no boxes', async () => {
  const env = answered({ MODE: 'part', REPLY: ' ' }, { boxes: BOXES });
  const core = await comments(env);
  assert.deepEqual(core.failures, ['the agent wrote no reply']);
  assert.equal(parts.boxesOf(parts.dirOf(env, 12)), '');
});

// what a task of the runner's catalogue returns: its own keys and the envelope's `status`,
// `boxes` and `open_questions`, a sub-issue both in `sub_issues` and as its box
const ENVELOPE = {
  report: 'The spec is ready.',
  sub_issues: SUB_ISSUES,
  status: 'ready',
  boxes: [
    { kind: 'acceptance' },
    { kind: 'choice', question: 'Which store?', answer: 'Redis', pick_one: true },
    { kind: 'choice', question: 'Which store?', answer: 'A file', pick_one: true },
    { kind: 'sub-issue', ...SUB_ISSUES[0] },
    { kind: 'choice', question: 'Which extras?', answer: 'Metrics', pick_one: false },
    { kind: 'choice', question: 'Which extras?', answer: 'Tracing', pick_one: false },
  ],
  open_questions: [{ text: 'Which port?' }],
};
// the contract's example less its acceptance box: the envelope proposes a sub-issue
const EXAMPLE = render(ENVELOPE.boxes.filter((b) => b.kind !== 'acceptance'));

test('a task output\'s envelope: its choices and its sub-issue are drawn, and no acceptance box, either way', async () => {
  const env = answered({ MODE: 'part' }, ENVELOPE);
  await comments(env);
  assert.equal(parts.boxesOf(parts.dirOf(env, 12)), EXAMPLE);

  const github = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply' }, ENVELOPE), github);
  assert.ok(github.calls[0].params.body.includes(`\n\n${EXAMPLE}\n\n<sub>[Run](${RUN})</sub>`));
});

test('a ready answer always ends with the box that approves it; any other answer never does', async () => {
  const READY = '**Ready?**\n\n- [ ] Approve this\n\n<!-- agent-boxes {"v":1,"boxes":[{"kind":"acceptance"}]} -->';
  const env = answered({ MODE: 'part' }, { status: 'ready', boxes: [] });
  await comments(env);
  assert.equal(parts.boxesOf(parts.dirOf(env, 12)), READY);
  const github = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply' }, { status: 'ready', boxes: [] }), github);
  assert.ok(github.calls[0].params.body.includes(`Planned.\n\n${READY}\n\n<sub>[Run](${RUN})</sub>`));

  for (const status of [{}, { status: 'working' }]) {
    const waits = answered({ MODE: 'part' }, { ...status, boxes: BOXES });
    await comments(waits);
    assert.equal(parts.boxesOf(parts.dirOf(waits, 12)), '');
    const posted = fake.github({ 'issues.updateComment': { id: 21 } });
    await comments(answered({ MODE: 'reply' }, { ...status, boxes: BOXES }), posted);
    assert.ok(posted.calls[0].params.body.includes(`Planned.\n\n<sub>[Run](${RUN})</sub>`));
    assert.ok(!posted.calls[0].params.body.includes('agent-boxes'));
  }
});

test('a task whose schema offers no acceptance ends a ready answer with no box to approve it', async () => {
  const env = answered({ MODE: 'part', APPROVES: 'false' }, { status: 'ready', boxes: BOXES });
  await comments(env);
  assert.equal(parts.boxesOf(parts.dirOf(env, 12)), '');
  const github = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply', APPROVES: 'false' }, { status: 'ready', boxes: BOXES }), github);
  assert.ok(!github.calls[0].params.body.includes('agent-boxes'));
});

const ASKED = questionsOf(ENVELOPE);

test('the open questions go with the boxes: beside the reply for comment/end, or above them in the reply\'s comment', async () => {
  assert.equal(ASKED, '**Open questions** — answer in a reply\n\n- Which port?');
  const env = answered({ MODE: 'part' }, ENVELOPE);
  await comments(env);
  const dir = parts.dirOf(env, 12);
  assert.deepEqual(parts.partsOf(dir), ['Planned.']);
  assert.equal(parts.questionsOf(dir), ASKED);

  const github = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply' }, ENVELOPE), github);
  assert.ok(github.calls[0].params.body.includes(`Planned.\n\n${ASKED}\n\n${EXAMPLE}\n\n<sub>[Run](${RUN})</sub>`));

  const alone = fake.github({ 'issues.updateComment': { id: 21 } });
  await comments(answered({ MODE: 'reply' }, { open_questions: ENVELOPE.open_questions }), alone);
  assert.ok(alone.calls[0].params.body.includes(`Planned.\n\n${ASKED}\n\n<sub>[Run](${RUN})</sub>`));
});

test('a turn with no open question takes an earlier turn\'s down; one without the key leaves them', async () => {
  const env = answered({ MODE: 'part' }, ENVELOPE);
  await comments(env);
  const dir = parts.dirOf(env, 12);
  await comments({ ...env, STRUCTURED_FILE: answered({}, { commit_message: 'Build it' }).STRUCTURED_FILE });
  assert.equal(parts.questionsOf(dir), ASKED);
  await comments({ ...env, STRUCTURED_FILE: answered({}, { open_questions: [] }).STRUCTURED_FILE });
  assert.equal(parts.questionsOf(dir), '');
  assert.equal(parts.boxesOf(dir), EXAMPLE, 'the boxes are their own key\'s');
});
