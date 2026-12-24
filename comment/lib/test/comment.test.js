const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const comment = require('../comment');
const parts = require('../parts');
const agent = require('../../../issue-agent/lib/comment');
const state = require('../../../issue-agent/lib/state');
const { render, sectionOf, questionsOf } = require('../../../issue-agent/lib/boxes');
const fake = require('../../../issue-agent/lib/test/fake');
const readBoxes = require('../../../issue-agent/lib/test/read-boxes');

const RUN = 'https://github.com/kubed-io/selenium-flow/actions/runs/7';
const APP = { login: 'kubed-io[bot]', type: 'Bot' };

// a thread GitHub keeps: comments made, edited and deleted, in time order
function thread() {
  const comments = [];
  let id = 100;
  let clock = 0;
  const find = (p) => {
    const c = comments.find((x) => x.id === p.comment_id);
    if (!c) throw Object.assign(new Error('Not Found'), { status: 404 });
    return c;
  };
  const make = (body) => {
    const c = { id: (id += 1), user: APP, body, created_at: `2026-11-03T10:00:${String((clock += 1)).padStart(2, '0')}Z` };
    comments.push(c);
    return c;
  };
  const t = { comments, make };
  const github = fake.github({
    'issues.createComment': (p) => make(p.body),
    'issues.updateComment': (p) => {
      if (t.beforeEdit) t.beforeEdit(p);
      return Object.assign(find(p), { body: p.body });
    },
    'issues.deleteComment': (p) => comments.splice(comments.indexOf(find(p)), 1) && null,
    'issues.getComment': (p) => find(p),
    'issues.listComments': () => [...comments],
  });
  // what n8n does under an in-flight reply: the placeholder again, below it, the old one gone
  const move = (from) => {
    const old = comments.find((c) => c.id === from);
    const copy = make(old.body);
    comments.splice(comments.indexOf(old), 1);
    return copy.id;
  };
  return Object.assign(t, { github, move });
}

function env(over = {}) {
  return { RUNNER_TEMP: fs.mkdtempSync(path.join(os.tmpdir(), 'comment-')), INPUT_NUMBER: '12', INPUT_RUN_URL: RUN, ...over };
}

const context = fake.context({ runId: 7 });

test('one part and one session read exactly as issue-agent\'s reply', () => {
  const seen = { key: 'issue-12', through: 't', id: '9' };
  const body = comment.answerBody({ texts: [agent.answer({ header: '📄 Plan', text: 'Done.\n' })], runUrl: RUN, seen: [{ ...seen, answered: 'x' }] });
  assert.equal(body, agent.reply({ header: '📄 Plan', text: 'Done.', runUrl: RUN, seen }));
});

test('parts join in order; every session\'s marker is read back from the trailing group', () => {
  const seen = [{ key: 'plan', through: 't1', id: '1' }, { key: 'code', through: 't2', id: '2' }];
  const body = comment.answerBody({ texts: ['Planned.', 'Built.', '> [!WARNING]\n> **Not committed:** `x`.'], runUrl: RUN, seen });
  assert.ok(body.startsWith(`${state.TAG}\nPlanned.\n\nBuilt.\n\n> [!WARNING]`));
  assert.ok(body.includes(`<sub>[Run](${RUN})</sub>\n${state.seenMarker(seen[0])}\n${state.seenMarker(seen[1])}`));
  assert.deepEqual(state.readSeenFor(body, 'plan'), seen[0]);
  assert.deepEqual(state.readSeenFor(body, 'code'), seen[1]);
  assert.equal(state.readSeenFor(body, 'other'), null);
});

test('the failure note keeps what finished, with its markers; with nothing, it is issue-agent\'s', () => {
  assert.equal(comment.failureBody({ prompt: 'Go', texts: [], runUrl: RUN, seen: [] }), agent.failure({ prompt: 'Go', runUrl: RUN }));
  const body = comment.failureBody({ prompt: '', texts: ['Planned.'], runUrl: RUN, seen: [{ key: 'plan', through: 't1', id: '1' }] });
  assert.ok(body.startsWith(`${state.TAG}\nPlanned.\n\n⚠️ I didn't finish this one.`));
  assert.deepEqual(state.readSeenFor(body, 'plan'), { key: 'plan', through: 't1', id: '1' });
});

test('start posts issue-agent\'s live placeholder and says where; end writes the parts where n8n moved it', async () => {
  const t = thread();
  const e = env({ INPUT_PROMPT: '' });
  const core = fake.core();
  core.saveState = (k, v) => { e[`STATE_${k}`] = v; };
  await comment.start({ github: t.github, context, core, env: e });
  const first = Number(core.outputs.comment_id);
  assert.equal(t.comments[0].body, agent.placeholder({ runUrl: RUN, runId: 7 }));
  assert.equal(core.outputs.number, '12');
  assert.equal(e.STATE_dir, parts.dirOf(e, 12));

  const dir = parts.dirOf(e, 12);
  parts.addPart(dir, 'issue-agent', 'First.');
  t.make(`${state.TAG}\nan in-flight reply`);
  const moved = t.move(first);
  parts.addPart(dir, 'issue-agent', 'Second.');
  parts.addSeen(dir, { key: 'k', through: 't', id: '3' });

  const out = fake.core();
  await comment.end({ github: t.github, context, core: out, env: e });
  assert.equal(out.outputs.comment_id, String(moved));
  const written = t.comments.find((c) => c.id === moved);
  assert.ok(written.body.startsWith(`${state.TAG}\nFirst.\n\nSecond.`));
  assert.equal(state.readPlaceholder(written.body), null);
  assert.equal(parts.isFinal(dir), true);

  // the job ends: start's post leaves the written comment alone
  const before = t.github.calls.length;
  await comment.post({ github: t.github, context, core: fake.core(), env: e });
  assert.equal(t.github.calls.length, before);
});

test('a comment without the run\'s marker is ended by its id', async () => {
  const t = thread();
  const e = env({ INPUT_LIVE: 'false' });
  const core = fake.core();
  core.saveState = () => {};
  await comment.start({ github: t.github, context, core, env: e });
  assert.equal(state.readPlaceholder(t.comments[0].body), null);
  parts.addPart(parts.dirOf(e, 12), 'issue-agent', 'Done.');
  await comment.end({ github: t.github, context, core: fake.core(), env: e });
  assert.ok(t.comments[0].body.includes('Done.'));
});

test('append goes after the parts, and alone it is still an answer', async () => {
  const t = thread();
  const e = env({ INPUT_APPEND: '> [!WARNING]\n> **Not committed:** `x`.' });
  const core = fake.core();
  core.saveState = () => {};
  await comment.start({ github: t.github, context, core, env: e });
  parts.addPart(parts.dirOf(e, 12), 'issue-agent', 'Done.');
  await comment.end({ github: t.github, context, core: fake.core(), env: e });
  assert.ok(t.comments[0].body.includes('Done.\n\n> [!WARNING]\n> **Not committed:** `x`.'));

  const alone = thread();
  const e2 = env({ INPUT_APPEND: 'Only this.' });
  await comment.start({ github: alone.github, context, core, env: e2 });
  await comment.end({ github: alone.github, context, core: fake.core(), env: e2 });
  assert.ok(alone.comments[0].body.includes('Only this.'));
});

test('end with no part takes the spinner down and writes nothing', async () => {
  const t = thread();
  const e = env();
  const core = fake.core();
  core.saveState = () => {};
  await comment.start({ github: t.github, context, core, env: e });
  const out = fake.core();
  await comment.end({ github: t.github, context, core: out, env: e });
  assert.equal(t.comments.length, 0);
  assert.equal(out.outputs.comment_id, '');
});

// a PR's answer with line comments: one review, nothing else left in the thread
async function answered({ lines, reviewRoute, boxes, questions, input = {}, routes = {}, said = '**Verdict: changes requested**\n\nOne thing.' }) {
  const t = thread();
  const reviews = [];
  const base = t.github;
  const github = fake.github({});
  github.rest = new Proxy({}, {
    get: (_, ns) => new Proxy({}, {
      get: (__, method) => async (params) => {
        const name = `${ns}.${method}`;
        if (name === 'pulls.createReview') {
          github.calls.push({ name, params });
          const out = reviewRoute ? reviewRoute(params) : { id: 900 + reviews.length };
          if (out instanceof Error) throw out;
          reviews.push(params);
          return { data: out };
        }
        if (['pulls.get', 'pulls.listFiles', 'repos.compareCommitsWithBasehead'].includes(name)) {
          github.calls.push({ name, params });
          if (!routes[name]) throw fake.notFound();
          return { data: routes[name] };
        }
        return base.rest[ns][method](params);
      },
    }),
  });
  github.paginate = base.paginate;
  const e = env(input);
  const core = fake.core();
  core.saveState = () => {};
  await comment.start({ github, context, core, env: e });
  const dir = parts.dirOf(e, 12);
  if (said) parts.addPart(dir, 'issue-agent', said);
  parts.addSeen(dir, { key: 'review-12', through: 't', id: '3' });
  if (lines) parts.addLines(dir, lines);
  if (boxes) parts.addBoxes(dir, boxes);
  if (questions) parts.addQuestions(dir, questions);
  const out = fake.core();
  await comment.end({ github, context, core: out, env: e });
  return { t, reviews, out, dir, calls: github.calls };
}

const ON = { path: 'a.py', line: 12, body: 'Name this.', suggestion: 'total = 0' };
const OFF = { path: 'a.py', line: 15, body: 'Off it.' };

test('line comments: the answer is one review, its body the whole answer, and no comment is left', async () => {
  const { t, reviews, out, dir } = await answered({ lines: { commit_id: 'abc', inline: [ON], outside: [OFF] } });
  assert.equal(reviews.length, 1);
  const [r] = reviews;
  assert.equal(r.event, 'COMMENT');
  assert.equal(r.commit_id, 'abc');
  assert.equal(r.pull_number, 12);
  assert.ok(r.body.startsWith(`${state.TAG}\n**Verdict: changes requested**\n\nOne thing.\n\n**Outside the diff**\n\n- **\`a.py:15\`**: Off it.`));
  assert.ok(r.body.includes(state.seenMarker({ key: 'review-12', through: 't', id: '3' })));
  assert.deepEqual(r.comments, [{ path: 'a.py', line: 12, side: 'RIGHT', body: 'Name this.\n\n```suggestion\ntotal = 0\n```' }]);
  assert.deepEqual(t.comments, []);
  assert.equal(out.outputs.review_id, '900');
  assert.equal(out.outputs.comment_id, '');
  assert.equal(parts.isFinal(dir), true);
});

test('a review GitHub refuses goes again with every comment in its body; still one post', async () => {
  let tries = 0;
  const { t, reviews, out } = await answered({
    lines: { commit_id: 'abc', inline: [ON], outside: [OFF] },
    reviewRoute: () => (tries++ === 0 ? Object.assign(new Error('Unprocessable'), { status: 422 }) : { id: 901 }),
  });
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].comments, []);
  assert.ok(reviews[0].body.includes('**Line comments**\n\n- **`a.py:12`**: Name this.'));
  assert.ok(reviews[0].body.includes('- **`a.py:15`**: Off it.'));
  assert.deepEqual(t.comments, []);
  assert.equal(out.outputs.review_id, '901');
});

test('refused twice: the answer is the one comment, the line comments listed in it', async () => {
  const { t, reviews, out } = await answered({
    lines: { commit_id: 'abc', inline: [ON], outside: [] },
    reviewRoute: () => Object.assign(new Error('Unprocessable'), { status: 422 }),
  });
  assert.equal(reviews.length, 0);
  assert.equal(t.comments.length, 1);
  assert.ok(t.comments[0].body.includes('One thing.\n\n**Line comments**\n\n- **`a.py:12`**: Name this.'));
  assert.equal(out.outputs.review_id, '');
  assert.equal(out.outputs.comment_id, String(t.comments[0].id));
});

test('only comments off the diff, or none: one comment, no review', async () => {
  const off = await answered({ lines: { commit_id: 'abc', inline: [], outside: [OFF] } });
  assert.equal(off.reviews.length, 0);
  assert.equal(off.t.comments.length, 1);
  assert.ok(off.t.comments[0].body.includes('One thing.\n\n**Outside the diff**\n\n- **`a.py:15`**: Off it.'));

  const none = await answered({});
  assert.equal(none.reviews.length, 0);
  assert.equal(none.t.comments.length, 1);
  assert.ok(!none.t.comments[0].body.includes('**Outside the diff**'));
  assert.equal(none.out.outputs.review_id, '');
});

// a.py shows lines 10 to 13 on its new side, at any commit
const SHOWN = [{ filename: 'a.py', status: 'modified', patch: '@@ -10,3 +10,4 @@\n ctx\n+new\n+more\n ctx2' }];
const PULL = {
  'pulls.get': { base: { ref: 'main' }, head: { sha: 'headsha' } },
  'pulls.listFiles': SHOWN,
  'repos.compareCommitsWithBasehead': { files: SHOWN },
};
const review = (...comments) => JSON.stringify({ comments });

test('comments from the input: split by the diff at review_sha, the PR\'s head without one, and one review', async () => {
  for (const [sha, commit] of [['abc', 'abc'], ['', 'headsha']]) {
    const { t, reviews, out } = await answered({ input: { INPUT_REVIEW: review(ON, OFF), INPUT_REVIEW_SHA: sha }, routes: PULL });
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].event, 'COMMENT');
    assert.equal(reviews[0].commit_id, commit);
    assert.deepEqual(reviews[0].comments, [{ path: 'a.py', line: 12, side: 'RIGHT', body: 'Name this.\n\n```suggestion\ntotal = 0\n```' }]);
    assert.ok(reviews[0].body.includes('One thing.\n\n**Outside the diff**\n\n- **`a.py:15`**: Off it.'));
    assert.deepEqual(t.comments, []);
    assert.equal(out.outputs.review_id, '900');
  }
});

test('an input with no comments reads no diff and changes nothing', async () => {
  const lines = { commit_id: 'abc', inline: [ON], outside: [OFF] };
  const was = [await answered({ lines }), await answered({})];
  for (const text of ['', 'null', '{}', '{"comments":[]}']) {
    const now = [await answered({ lines, input: { INPUT_REVIEW: text } }), await answered({ input: { INPUT_REVIEW: text } })];
    now.forEach((n, i) => {
      assert.deepEqual(n.calls, was[i].calls);
      assert.deepEqual(n.reviews, was[i].reviews);
      assert.deepEqual(n.t.comments, was[i].t.comments);
      assert.deepEqual(n.out.notices, []);
    });
  }
});

test('input that is not JSON: a warning, and the answer as it would have been', async () => {
  const { t, reviews, out } = await answered({ input: { INPUT_REVIEW: '{"comments": [' }, routes: PULL });
  assert.equal(reviews.length, 0);
  assert.equal(t.comments.length, 1);
  assert.ok(t.comments[0].body.includes('One thing.'));
  assert.equal(out.notices.length, 1);
});

test('comments on an issue, or on a diff that cannot be read: all listed in the one comment', async () => {
  for (const routes of [{}, { 'pulls.get': PULL['pulls.get'] }]) {
    const { t, reviews } = await answered({ input: { INPUT_REVIEW: review(ON, OFF) }, routes });
    assert.equal(reviews.length, 0);
    assert.equal(t.comments.length, 1);
    assert.ok(t.comments[0].body.includes('One thing.\n\n**Line comments**\n\n- **`a.py:12`**: Name this.'));
    assert.ok(t.comments[0].body.includes('- **`a.py:15`**: Off it.'));
  }
});

test('comments from the input and from a step: one review on their commit', async () => {
  const step = { path: 'a.py', line: 11, body: 'From the step.' };
  const { reviews } = await answered({ lines: { commit_id: 'abc', inline: [step], outside: [] }, input: { INPUT_REVIEW: review(ON), INPUT_REVIEW_SHA: 'abc' }, routes: PULL });
  assert.equal(reviews.length, 1);
  assert.deepEqual(reviews[0].comments.map((c) => c.line), [11, 12]);
});

test('on two commits: one review on the input\'s, the step\'s comments listed and never moved to it', async () => {
  const step = { path: 'a.py', line: 11, body: 'From the step.' };
  const { t, reviews } = await answered({ lines: { commit_id: 'olderolder', inline: [step], outside: [] }, input: { INPUT_REVIEW: review(ON) }, routes: PULL });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].commit_id, 'headsha');
  assert.deepEqual(reviews[0].comments.map((c) => c.line), [12]);
  assert.ok(reviews[0].body.includes('**Line comments on olderol**\n\n- **`a.py:11`**: From the step.'));
  assert.deepEqual(t.comments, []);
});

test('comments with no part are still an answer', async () => {
  const { reviews, out } = await answered({ said: '', input: { INPUT_REVIEW: review(ON) }, routes: PULL });
  assert.equal(reviews.length, 1);
  assert.equal(out.outputs.review_id, '900');
});

const BOXES = render([
  { kind: 'choice', question: 'Which store?', answer: 'Redis', pick_one: true },
  { kind: 'choice', question: 'Which store?', answer: 'A file', pick_one: true },
  { kind: 'sub-issue', title: 'The reader', why: 'It merges on its own.', type: 'Feature' },
  { kind: 'acceptance' },
]);
const TICKABLE = ['- [ ] Redis', '- [ ] A file', '- [ ] ✨ Feature: The reader — It merges on its own.', '- [ ] Approve this'];
// under the boxes: only the run link and the seen markers
const closes = (body) => body.includes(`\n\n${BOXES}\n\n<sub>[Run](${RUN})</sub>\n<!--`);

test('the boxes come last: after every part, the append and the listed comments', async () => {
  const t = thread();
  const e = env({ INPUT_APPEND: 'Not committed.' });
  const core = fake.core();
  core.saveState = () => {};
  await comment.start({ github: t.github, context, core, env: e });
  const dir = parts.dirOf(e, 12);
  parts.addBoxes(dir, BOXES);
  parts.addPart(dir, 'issue-agent', 'Planned.');
  parts.addSeen(dir, { key: 'plan', through: 't1', id: '1' });
  await comment.end({ github: t.github, context, core: fake.core(), env: e });
  assert.ok(t.comments[0].body.startsWith(`${state.TAG}\nPlanned.\n\nNot committed.\n\n${BOXES}\n\n<sub>[Run]`));
  assert.deepEqual(state.readSeenFor(t.comments[0].body, 'plan'), { key: 'plan', through: 't1', id: '1' });

  const off = await answered({ lines: { commit_id: 'abc', inline: [], outside: [OFF] }, boxes: BOXES });
  assert.ok(off.t.comments[0].body.includes(`: Off it.\n\n${BOXES}\n\n<sub>[Run]`));
});

// a line comment whose own text is a task list, and a suggestion that is one
const LISTY = { path: 'a.py', line: 15, body: 'Do these:\n- [ ] one\n- [x] two', suggestion: '- [ ] three' };
const refused = () => Object.assign(new Error('Unprocessable'), { status: 422 });

test('a review ends with the boxes: posted, posted again with every comment in its body, and as the comment when refused twice', async () => {
  const lines = { commit_id: 'abc', inline: [ON], outside: [LISTY] };
  const once = await answered({ lines, boxes: BOXES });
  assert.ok(once.reviews[0].body.includes('**Outside the diff**'));
  assert.deepEqual(once.t.comments, []);

  let tries = 0;
  const again = await answered({ lines, boxes: BOXES, reviewRoute: () => (tries++ === 0 ? refused() : { id: 901 }) });
  assert.ok(again.reviews[0].body.includes('**Line comments**'));
  assert.deepEqual(again.reviews[0].comments, []);

  const never = await answered({ lines, boxes: BOXES, reviewRoute: refused });
  assert.equal(never.reviews.length, 0);
  assert.ok(never.t.comments[0].body.includes('**Line comments**'));

  for (const body of [once.reviews[0].body, again.reviews[0].body, never.t.comments[0].body]) {
    assert.ok(closes(body));
    assert.deepEqual(readBoxes(body).lines, TICKABLE, 'no line of a listed comment is taken for a box');
    assert.deepEqual(state.readSeenFor(body, 'review-12'), { key: 'review-12', through: 't', id: '3' });
  }
  assert.deepEqual(once.out.notices, [], 'nothing is left out, so nothing is warned of');
});

test('line comments from the input: the boxes close the review, and the comment when there is none', async () => {
  const INPUT = { INPUT_REVIEW: review(ON, OFF), INPUT_REVIEW_SHA: 'abc' };
  const posted = await answered({ input: INPUT, routes: PULL, boxes: BOXES });
  assert.equal(posted.reviews.length, 1);
  assert.ok(closes(posted.reviews[0].body));

  const step = { path: 'a.py', line: 11, body: 'From the step.' };
  const two = await answered({ lines: { commit_id: 'olderolder', inline: [step], outside: [] }, input: { INPUT_REVIEW: review(ON) }, routes: PULL, boxes: BOXES });
  assert.ok(two.reviews[0].body.includes(`: From the step.\n\n${BOXES}\n`));

  // an issue, or a pull request whose diff cannot be read
  for (const routes of [{}, { 'pulls.get': PULL['pulls.get'] }]) {
    const listed = await answered({ input: INPUT, routes, boxes: BOXES });
    assert.equal(listed.reviews.length, 0);
    assert.ok(listed.t.comments[0].body.includes(`: Off it.\n\n${BOXES}\n`));
    assert.ok(closes(listed.t.comments[0].body));
  }
});

const ASKED = questionsOf({ open_questions: [{ text: 'Which port?' }, { text: 'Does it need auth?', from: 14 }] });

test('the open questions close the answer above the boxes, in a comment and in a review, however it is posted', async () => {
  const lines = { commit_id: 'abc', inline: [ON], outside: [OFF] };
  const asks = { boxes: BOXES, questions: ASKED };
  const plain = await answered({ ...asks, input: { INPUT_APPEND: 'Not committed.' } });
  assert.ok(plain.t.comments[0].body.includes(`One thing.\n\nNot committed.\n\n${ASKED}\n\n${BOXES}\n\n<sub>[Run]`));

  const once = await answered({ ...asks, lines });
  let tries = 0;
  const again = await answered({ ...asks, lines, reviewRoute: () => (tries++ === 0 ? refused() : { id: 901 }) });
  const never = await answered({ ...asks, lines, reviewRoute: refused });
  const given = await answered({ ...asks, input: { INPUT_REVIEW: review(ON, OFF), INPUT_REVIEW_SHA: 'abc' }, routes: PULL });
  const issue = await answered({ ...asks, input: { INPUT_REVIEW: review(ON, OFF) } });
  assert.equal(never.reviews.length + issue.reviews.length, 0);
  for (const body of [once.reviews[0].body, again.reviews[0].body, never.t.comments[0].body, given.reviews[0].body, issue.t.comments[0].body]) {
    assert.ok(body.includes(`: Off it.\n\n${ASKED}\n\n${BOXES}\n\n<sub>[Run](${RUN})</sub>\n<!--`));
    assert.deepEqual(readBoxes(body).lines, TICKABLE);
  }

  const alone = await answered({ questions: ASKED, lines });
  assert.ok(alone.reviews[0].body.includes(`: Off it.\n\n${ASKED}\n\n<sub>[Run](${RUN})</sub>\n<!--`));
});

test('n8n moves it between the lookup and the edit: once more; with none left, a new comment', async () => {
  const t = thread();
  const e = env();
  const core = fake.core();
  core.saveState = () => {};
  await comment.start({ github: t.github, context, core, env: e });
  parts.addPart(parts.dirOf(e, 12), 'issue-agent', 'Done.');
  // the lookup sees the old one, which is gone by the edit
  let moved = 0;
  t.beforeEdit = (p) => { if (!moved) moved = t.move(p.comment_id); };
  const out = fake.core();
  await comment.end({ github: t.github, context, core: out, env: e });
  assert.equal(t.comments.length, 1);
  assert.equal(out.outputs.comment_id, String(moved));
  assert.ok(t.comments[0].body.includes('Done.'));
  assert.equal(t.github.calls.filter((c) => c.name === 'issues.updateComment').length, 2);

  const gone = thread();
  const e2 = env();
  parts.open(parts.dirOf(e2, 12), { comment_id: 999, number: 12, run_url: RUN });
  parts.addPart(parts.dirOf(e2, 12), 'issue-agent', 'Done.');
  await comment.end({ github: gone.github, context, core: fake.core(), env: e2 });
  assert.equal(gone.comments.length, 1);
});

test('without comment/end, start\'s post turns the comment into the failure note; a second end is refused', async () => {
  const t = thread();
  const e = env({ INPUT_PROMPT: 'Plan it' });
  const core = fake.core();
  core.saveState = (k, v) => { e[`STATE_${k}`] = v; };
  await comment.start({ github: t.github, context, core, env: e });
  const dir = parts.dirOf(e, 12);
  parts.addPart(dir, 'issue-agent', 'Planned.');
  parts.addSeen(dir, { key: 'plan', through: 't1', id: '1' });
  const out = fake.core();
  await comment.post({ github: t.github, context, core: out, env: e });
  const body = t.comments[0].body;
  assert.ok(body.startsWith(`${state.TAG}\n<details><summary>What this answers</summary>\n\n> Plan it\n\n</details>\n\nPlanned.\n\n⚠️ I didn't finish this one.`));
  assert.deepEqual(state.readSeenFor(body, 'plan'), { key: 'plan', through: 't1', id: '1' });
  assert.equal(out.notices.length, 1);

  parts.finalize(dir, 1);
  await assert.rejects(comment.end({ github: t.github, context, core: fake.core(), env: e }), /already written/);
  await assert.rejects(comment.end({ github: t.github, context, core: fake.core(), env: env({ INPUT_NUMBER: '13' }) }), /no comment\/start/);
});

test('the failure note keeps the open questions and the boxes of a turn that finished, last', async () => {
  const t = thread();
  const e = env();
  const core = fake.core();
  core.saveState = (k, v) => { e[`STATE_${k}`] = v; };
  await comment.start({ github: t.github, context, core, env: e });
  const dir = parts.dirOf(e, 12);
  parts.addPart(dir, 'issue-agent', 'Planned.');
  parts.addBoxes(dir, BOXES);
  parts.addQuestions(dir, ASKED);
  parts.addSeen(dir, { key: 'plan', through: 't1', id: '1' });
  await comment.post({ github: t.github, context, core: fake.core(), env: e });
  const { body } = t.comments[0];
  assert.ok(body.startsWith(`${state.TAG}\nPlanned.\n\n⚠️ I didn't finish this one.`));
  assert.ok(body.includes(`for what went wrong.\n\n${ASKED}\n\n${BOXES}\n`));
  assert.deepEqual(state.readSeenFor(body, 'plan'), { key: 'plan', through: 't1', id: '1' });
});

test('post with no state (start never posted) does nothing', async () => {
  const github = fake.github();
  await comment.post({ github, context, core: fake.core(), env: env() });
  assert.equal(github.calls.length, 0);
});

// runs GitHub can be asked about, by id
function runsOf(status) {
  return fake.github({
    'actions.getWorkflowRun': (p) => {
      if (status[p.run_id] instanceof Error) throw status[p.run_id];
      return { status: status[p.run_id] };
    },
  });
}

// context's repository, so the placeholder's run link is this repository's
const runLink = (id) => `https://github.com/kubed-io/selenium-flow/actions/runs/${id}/job/1`;

test('start closes the placeholder of a run that ended without one: it lost its runner', async () => {
  const t = thread();
  const lost = t.make(agent.placeholder({ prompt: 'Build it\nnow', runUrl: runLink(5), runId: 5 }));
  // a review's never moves, so it has no marker: its run is the link's
  const unmarked = t.make(agent.placeholder({ runUrl: runLink(6) }));
  const running = t.make(agent.placeholder({ runUrl: runLink(8), runId: 8 }));
  const own = t.make(agent.placeholder({ runUrl: runLink(7), runId: 7 }));
  const answer = t.make(agent.reply({ text: `Done. The thread said "Working on it…".`, runUrl: runLink(5) }));
  const pasted = t.make(agent.placeholder({ runUrl: runLink(5), runId: 5 }));
  pasted.user = { login: 'someone', type: 'User' };
  const before = [running, own, answer, pasted].map((c) => c.body);

  const core = fake.core();
  core.saveState = () => {};
  const runs = runsOf({ 5: 'completed', 6: 'completed', 8: 'in_progress' });
  await comment.start({ github: t.github, runs, context, core, env: env({ INPUT_PROMPT: 'Again' }) });

  assert.equal(lost.body, agent.failure({ prompt: 'Build it\nnow', runUrl: runLink(5) }));
  assert.equal(unmarked.body, agent.failure({ runUrl: runLink(6) }));
  assert.deepEqual([running, own, answer, pasted].map((c) => c.body), before);
  assert.equal(t.comments.at(-1).body, agent.placeholder({ prompt: 'Again', runUrl: RUN, runId: 7 }), 'then its own');
});

test('a run that cannot be read keeps its placeholder, and the turn still gets its own', async () => {
  const t = thread();
  const old = t.make(agent.placeholder({ runUrl: runLink(5), runId: 5 }));
  const body = old.body;
  const core = fake.core();
  core.saveState = () => {};
  const forbidden = Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
  await comment.start({ github: t.github, runs: runsOf({ 5: forbidden }), context, core, env: env() });
  assert.equal(old.body, body);
  assert.match(core.notices.join('\n'), /run 5.*Resource not accessible/);
  assert.equal(t.comments.length, 2);
});

const NOTE = '> [!CAUTION]\n> **Nothing was committed.**';

test('amend puts its note on top of the answer already posted, boxes and markers as they were', async () => {
  const t = thread();
  const body = `${state.TAG}\nBuild is done.\n\n<sub>[Run](${RUN})</sub>\n${state.seenMarker({ key: 'code-12', through: 't', id: '3' })}`;
  const posted = t.make(body);
  await comment.amend({ github: t.github, context, core: fake.core(), env: env({ INPUT_COMMENT_ID: String(posted.id), INPUT_NOTE: NOTE }) });
  assert.equal(t.comments.length, 1);
  assert.equal(t.comments[0].body, body.replace(`${state.TAG}\n`, `${state.TAG}\n${NOTE}\n\n`));
  assert.deepEqual(state.readSeenFor(t.comments[0].body, 'code-12'), { key: 'code-12', through: 't', id: '3' });
});

test('amend edits a review\'s body when the answer went as one', async () => {
  const github = fake.github({
    'pulls.getReview': { body: `${state.TAG}\nDone.` },
    'pulls.updateReview': (p) => p,
  });
  await comment.amend({ github, context, core: fake.core(), env: env({ INPUT_REVIEW_ID: '900', INPUT_NOTE: NOTE }) });
  const sent = github.calls.find((c) => c.name === 'pulls.updateReview').params;
  assert.equal(sent.pull_number, 12);
  assert.equal(sent.review_id, 900);
  assert.equal(sent.body, `${state.TAG}\n${NOTE}\n\nDone.`);
});

test('amend with no answer to put it on says it in a comment of its own, and with no note does nothing', async () => {
  const t = thread();
  await comment.amend({ github: t.github, context, core: fake.core(), env: env({ INPUT_NOTE: NOTE }) });
  assert.equal(t.comments[0].body, `${state.TAG}\n${NOTE}`);
  const quiet = thread();
  await comment.amend({ github: quiet.github, context, core: fake.core(), env: env({ INPUT_NOTE: '  ' }) });
  assert.deepEqual(quiet.comments, []);
});
