const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const io = require('../io');
const comment = require('../comment');
const parts = require('../parts');

test('the client pages through comments and carries GitHub\'s status on an error', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push(`${init.method} ${url}`);
    if (init.method === 'PATCH') return { ok: false, status: 404, text: async () => 'Not Found' };
    const page = Number(new URL(url).searchParams.get('page'));
    return { ok: true, status: 200, json: async () => (page === 1 ? Array(100).fill({ id: 1 }) : [{ id: 2 }]) };
  });
  const github = io.client('tok', { GITHUB_API_URL: 'https://api' });
  const all = await github.paginate(github.rest.issues.listComments, { owner: 'o', repo: 'r', issue_number: 3, per_page: 100 });
  assert.equal(all.length, 101);
  assert.deepEqual(seen, ['GET https://api/repos/o/r/issues/3/comments?per_page=100&page=1', 'GET https://api/repos/o/r/issues/3/comments?per_page=100&page=2']);
  await assert.rejects(github.rest.issues.updateComment({ owner: 'o', repo: 'r', comment_id: 9, body: 'x' }), (e) => e.status === 404);
});

test('outputs and state are delimited blocks in the runner\'s files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'io-'));
  const env = { GITHUB_OUTPUT: path.join(dir, 'out'), GITHUB_STATE: path.join(dir, 'state') };
  const core = io.core(env);
  core.setOutput('comment_id', '55');
  core.saveState('dir', '/t/issue-comment/12');
  assert.match(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8'), /^comment_id<<(ghadelimiter_[\w-]+)\n55\n\1\n$/);
  assert.match(fs.readFileSync(env.GITHUB_STATE, 'utf8'), /^dir<<(ghadelimiter_[\w-]+)\n\/t\/issue-comment\/12\n\1\n$/);
  assert.deepEqual(io.context({ GITHUB_REPOSITORY: 'kubed-io/redis', GITHUB_RUN_ID: '7' }), { repo: { owner: 'kubed-io', repo: 'redis' }, runId: 7 });
});

// the fakes answer any method, so only these see one the client does not have
const FILES = [{ filename: 'a.py', status: 'modified', patch: '@@ -1 +1,2 @@\n ctx\n+new' }];
for (const [what, sha, diffRoute] of [
  ['on the PR\'s head', '', 'GET /repos/o/r/pulls/12/files?per_page=100&page=1'],
  ['on a commit', 'abc', 'GET /repos/o/r/compare/release%2F1...abc?per_page=100&page=1'],
]) test(`comment/end posts a review ${what} through the client it is really given`, async (t) => {
  const seen = [];
  const routes = {
    'GET /repos/o/r/pulls/12': { base: { ref: 'release/1' }, head: { sha: 'headsha' } },
    [diffRoute]: diffRoute.includes('/compare/') ? { files: FILES } : FILES,
    'POST /repos/o/r/pulls/12/reviews': { id: 900 },
    'GET /repos/o/r/issues/12/comments?per_page=100&page=1': [],
    'DELETE /repos/o/r/issues/comments/5': null,
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const key = `${init.method} ${url.replace('https://api', '')}`;
    seen.push({ key, body: init.body && JSON.parse(init.body) });
    if (!(key in routes)) return { ok: false, status: 404, text: async () => 'Not Found' };
    return { ok: true, status: routes[key] === null ? 204 : 200, json: async () => routes[key] };
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'io-'));
  const env = {
    RUNNER_TEMP: dir,
    GITHUB_API_URL: 'https://api',
    GITHUB_OUTPUT: path.join(dir, 'out'),
    INPUT_NUMBER: '12',
    INPUT_REVIEW: JSON.stringify({ comments: [{ path: 'a.py', line: 2, body: 'Name this.' }] }),
    INPUT_REVIEW_SHA: sha,
  };
  parts.open(parts.dirOf(env, 12), { comment_id: 5, number: 12, run_url: 'https://run' });
  parts.addPart(parts.dirOf(env, 12), 'task', 'One thing.');
  const context = { repo: { owner: 'o', repo: 'r' }, runId: 7 };
  await comment.end({ github: io.client('tok', env), context, core: io.core(env), env });
  assert.deepEqual(seen.map((c) => c.key), Object.keys(routes));
  const { body, ...review } = seen[2].body;
  assert.ok(body.includes('One thing.'));
  assert.deepEqual(review, { commit_id: sha || 'headsha', event: 'COMMENT', comments: [{ path: 'a.py', line: 2, side: 'RIGHT', body: 'Name this.' }] });
});

test('the client reads a run by its id', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push(`${init.method} ${url} ${init.headers.authorization}`);
    return { ok: true, status: 200, json: async () => ({ status: 'completed' }) };
  });
  const github = io.client('runs-token', { GITHUB_API_URL: 'https://api' });
  const { data } = await github.rest.actions.getWorkflowRun({ owner: 'o', repo: 'r', run_id: 5 });
  assert.equal(data.status, 'completed');
  assert.deepEqual(seen, ['GET https://api/repos/o/r/actions/runs/5 Bearer runs-token']);
});

test('the client reads and edits a comment and a review by id', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push(`${init.method} ${url}`);
    return { ok: true, status: 200, json: async () => ({}) };
  });
  const { rest } = io.client('tok', { GITHUB_API_URL: 'https://api' });
  const at = { owner: 'o', repo: 'r' };
  await rest.issues.getComment({ ...at, comment_id: 5 });
  await rest.pulls.getReview({ ...at, pull_number: 3, review_id: 9 });
  await rest.pulls.updateReview({ ...at, pull_number: 3, review_id: 9, body: 'x' });
  assert.deepEqual(seen, ['GET https://api/repos/o/r/issues/comments/5', 'GET https://api/repos/o/r/pulls/3/reviews/9', 'PUT https://api/repos/o/r/pulls/3/reviews/9']);
});

test('the client reads and edits a description, and a GraphQL error is an error though it answers 200', async (t) => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([`${init.method} ${url}`, init.body && JSON.parse(init.body)]);
    const bad = url.endsWith('/graphql') && JSON.parse(init.body).variables.thread === 'bad';
    return { ok: true, status: 200, json: async () => (url.endsWith('/graphql') ? { data: { ok: 1 }, errors: bad ? [{ message: 'no such thread' }] : undefined } : { body: 'b' }) };
  });
  const github = io.client('tok', { GITHUB_API_URL: 'https://api' });
  const at = { owner: 'o', repo: 'r', issue_number: 3 };
  assert.equal((await github.rest.issues.get(at)).data.body, 'b');
  await github.rest.issues.update({ ...at, body: 'new' });
  assert.deepEqual(await github.graphql('mutation', { thread: 'T1' }), { ok: 1 });
  await assert.rejects(github.graphql('mutation', { thread: 'bad' }), /no such thread/);
  assert.deepEqual(seen.slice(0, 3), [
    ['GET https://api/repos/o/r/issues/3', undefined],
    ['PATCH https://api/repos/o/r/issues/3', { body: 'new' }],
    ['POST https://api/graphql', { query: 'mutation', variables: { thread: 'T1' } }],
  ]);
});
