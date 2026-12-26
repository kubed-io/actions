// What a turn leaves beside its answer, and comment/end writes: its notes and its thread replies.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const comment = require('../comment');
const parts = require('../parts');
const agent = require('../../../issue-agent/lib/comment');
const state = require('../../../issue-agent/lib/state');
const thread = require('../../../issue-agent/lib/thread');
const fake = require('../../../issue-agent/lib/test/fake');

const context = fake.context({ runId: 7 });
const dead = () => Object.assign(new Error('Bad credentials'), { status: 401 });
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'beside-'));

// GitHub with the pull request #12, whose description and threads are kept
function pull(over = {}) {
  const kept = { body: 'Closes #11', posted: [], replies: [], resolved: [] };
  const github = fake.github({
    'issues.get': () => ({ number: 12, body: kept.body }),
    'issues.update': (p) => { kept.body = p.body; },
    'issues.listComments': [],
    'issues.updateComment': (p) => { kept.posted.push(p.body); return { id: p.comment_id }; },
    'graphql:addPullRequestReviewThreadReply': (p) => { kept.replies.push(p.thread); },
    'graphql:resolveReviewThread': (p) => { kept.resolved.push(p.thread); },
    ...over,
  });
  return { github, kept };
}

const OUTPUT = { reply: 'Built.', notes: 'Next: task 2.', threads: [{ id: 'T1', reply: 'Fixed.', resolve: true }, { id: 'T2', reply: 'Declined.', resolve: false }] };

// issue-agent's last step, on the token its turn began with
async function handOn({ dir, github, structured = OUTPUT, over = {} }) {
  const file = path.join(dir, 'structured.json');
  fs.writeFileSync(file, JSON.stringify(structured));
  const env = { MODE: 'part', LIVE: 'true', IS_PR: 'true', THREADS: 'true', THREADS_FROM: '', APPROVES: 'false', RUNNER_TEMP: dir, NUMBER: '12', COMMENT_ID: '21', STRUCTURED_FILE: file, REPLY: structured.reply, HEADER: '', PROMPT: '', SESSION_KEY: 'pr-12', THROUGH: 't', THROUGH_ID: '20', RUN_URL: 'https://run/7', ...over };
  Object.assign(process.env, env);
  const core = fake.core();
  await agent.run({ github, context, core });
  for (const k of Object.keys(env)) delete process.env[k];
  return core;
}

function opened() {
  const dir = temp();
  parts.open(parts.dirOf({ RUNNER_TEMP: dir }, 12), { comment_id: 21, number: 12, run_url: 'https://run/7' });
  return dir;
}

const endEnv = (dir) => ({ RUNNER_TEMP: dir, INPUT_NUMBER: '12' });

test('a turn that outlived its token: the answer, the notes and the thread replies all go out on comment/end\'s', async () => {
  const dir = opened();
  const gone = fake.github({ 'issues.get': dead(), 'issues.update': dead(), 'issues.listComments': dead(), graphql: dead() });
  const handed = await handOn({ dir, github: gone });
  assert.deepEqual(handed.failures, []);
  assert.equal(handed.notices.length, 1, 'the messages sent into the turn could not be looked up');

  const { github, kept } = pull();
  const core = fake.core();
  await comment.end({ github, context, core, env: endEnv(dir) });
  assert.equal(kept.posted.length, 1);
  assert.ok(kept.posted[0].includes('Built.'));
  assert.deepEqual(state.readSeenFor(kept.posted[0], 'pr-12'), { key: 'pr-12', through: 't', id: '20' });
  assert.ok(kept.body.startsWith('Closes #11') && kept.body.includes('Next: task 2.'));
  assert.deepEqual([kept.replies, kept.resolved], [['T1', 'T2'], ['T1']]);
  assert.deepEqual(core.notices, []);
});

test('notes and a thread reply that GitHub refuses are warnings: the answer is posted and the other thread answered', async () => {
  const dir = opened();
  await handOn({ dir, github: pull().github });
  const { github, kept } = pull({
    'issues.update': dead(),
    'graphql:addPullRequestReviewThreadReply': (p) => { if (p.thread === 'T1') throw dead(); kept.replies.push(p.thread); },
  });
  const core = fake.core();
  await comment.end({ github, context, core, env: endEnv(dir) });
  assert.equal(kept.posted.length, 1);
  assert.deepEqual([kept.replies, kept.resolved], [['T2'], []]);
  assert.equal(core.notices.length, 2);
});

test('an answer that could not be posted still fails the step, and the notes are kept', async () => {
  const dir = opened();
  await handOn({ dir, github: pull().github });
  const { github, kept } = pull({ 'issues.updateComment': new Error('down') });
  await assert.rejects(comment.end({ github, context, core: fake.core(), env: endEnv(dir) }), /down/);
  assert.ok(kept.body.includes('Next: task 2.'));
  await assert.rejects(comment.end({ github, context, core: fake.core(), env: endEnv(dir) }));
  assert.deepEqual(kept.replies, ['T1', 'T2'], 'each reply is posted once');
});

test('without comment/end, start\'s post writes them with the failure note', async () => {
  const dir = opened();
  await handOn({ dir, github: pull().github });
  const { github, kept } = pull();
  await comment.post({ github, context, core: fake.core(), env: { STATE_dir: parts.dirOf({ RUNNER_TEMP: dir }, 12) } });
  assert.ok(kept.posted[0].includes('I didn\'t finish'));
  assert.ok(kept.body.includes('Next: task 2.'));
});

test('a turn on an issue answers the threads of its pull request, from its task\'s own output', async () => {
  const dir = opened();
  await handOn({ dir, github: pull().github, structured: { reply: 'Fixed.', notes: '', output: { threads: OUTPUT.threads } }, over: { IS_PR: 'false', THREADS_FROM: 'output' } });
  const { github, kept } = pull();
  await comment.end({ github, context, core: fake.core(), env: endEnv(dir) });
  assert.deepEqual([kept.replies, kept.resolved], [['T1', 'T2'], ['T1']]);
});

test('threads are left only when the caller lets the turn answer them', async () => {
  const dir = opened();
  await handOn({ dir, github: pull().github, over: { THREADS: 'false' } });
  assert.deepEqual(parts.besideOf(parts.dirOf({ RUNNER_TEMP: dir }, 12)), { notes: 'Next: task 2.', threads: [] });
});

test('two turns in one job: the notes are the last turn\'s, the thread replies are both\'s, and taking them empties it', () => {
  const dir = temp();
  parts.addBeside(dir, { notes: 'one', threads: [{ id: 'T1' }] });
  parts.addBeside(dir, { notes: 'two', threads: [{ id: 'T2' }] });
  parts.addBeside(dir, { notes: ' ' });
  assert.deepEqual(parts.takeBeside(dir), { notes: 'two', threads: [{ id: 'T1' }, { id: 'T2' }] });
  assert.deepEqual(parts.takeBeside(dir), { notes: '', threads: [] });
});

test('the second turn of a job starts from the first one\'s notes, before comment/end has written them', async () => {
  const dir = opened();
  const ws = temp();
  parts.addBeside(parts.dirOf({ RUNNER_TEMP: dir }, 12), { notes: 'From the first turn.' });
  const issue = { number: 12, title: 'T', body: 'Do it.', user: { login: 'kferrone', id: 4399427, type: 'User' }, created_at: '2026-11-03T10:00:00Z', labels: [] };
  const env = { GITHUB_WORKSPACE: ws, RUNNER_TEMP: dir, NUMBER: '12', PROMPT: '', TRUSTED_IDS: '4399427', TRUSTED_BOTS: '', SESSION_KEY: 'code-12', SCRATCH_DIR: '.issue', RESUMED: 'false', COMMENT_ID: '21' };
  Object.assign(process.env, env);
  await thread.run({ github: fake.github({ 'issues.get': issue, 'issues.listComments': [] }), context, core: fake.core() });
  for (const k of Object.keys(env)) delete process.env[k];
  assert.equal(fs.readFileSync(path.join(ws, '.issue', 'notes.md'), 'utf8'), 'From the first turn.\n');
});
