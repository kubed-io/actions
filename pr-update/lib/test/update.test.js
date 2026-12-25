const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pr = require('../update');
const fake = require('../../../git/lib/test/fake');

const WIKI = 'https://github.com/kubed-io/x.wiki.git';
// a `git diff-tree -r -z` row
const diff = (was, mode, sha, status, p) => `:${was} ${mode} ${'0'.repeat(7)} ${sha} ${status}\0${p}\0`;
const POINTER = diff('160000', '160000', 'wikihead', 'M', 'docs');

// a stage line of `git ls-files -u -z`
const stage = (mode, sha, n, p) => `${mode} ${sha} ${n}\t${p}`;
const DOCS = [stage('160000', 'ba5e', 1, 'docs'), stage('160000', 'a11ce', 2, 'docs'), stage('160000', 'b0b', 3, 'docs')];
const LOG = [stage('100644', 'c1', 1, 'CHANGELOG.md'), stage('100644', 'c2', 2, 'CHANGELOG.md'), stage('100644', 'c3', 3, 'CHANGELOG.md')];
const OTHER = [stage('100644', 'e1', 1, 'src/x.py'), stage('100644', 'e2', 2, 'src/x.py'), stage('100644', 'e3', 3, 'src/x.py')];

// git answered from `routes`: the start of a command line → stdout, or [code, stdout, stderr]
function git(routes) {
  const calls = [];
  return {
    calls,
    getExecOutput: async (cmd, args) => {
      const line = args.slice(2).join(' ');
      calls.push(line);
      const key = Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => line.startsWith(k));
      let got = key === undefined ? '' : routes[key];
      if (typeof got === 'function') got = got(line);
      const [exitCode, stdout, stderr] = Array.isArray(got) ? got : [0, got, ''];
      return { exitCode, stdout, stderr: stderr || '' };
    },
  };
}

// a conflicted merge: the checkout's head is behind, and `ls-files -u` lists `conflicts`
function conflicted(conflicts, over = {}) {
  return {
    'merge-base --is-ancestor refs/remotes/origin/main': [1, ''],
    '-c user.name=pr-update -c user.email=pr-update@users.noreply.github.com -c merge.conflictStyle=merge merge': [1, 'CONFLICT (content)'],
    'rev-parse refs/remotes/origin/': 'head5\n',
    'rev-parse FETCH_HEAD': 'wikihead\n',
    'ls-files -u -z': `${conflicts.join('\0')}\0`,
    config: (line) => {
      if (line.includes('--get-regexp')) return 'submodule.docs.path docs\n';
      if (line.endsWith('submodule.docs.url')) return `${WIKI}\n`;
      return [1, ''];
    },
    'merge-base --is-ancestor': [0, ''],
    'rev-parse refs/remotes/origin/main': 'base5\n',
    'rev-parse head5^{tree}': 'htree\n',
    'write-tree': 'tree5\n',
    'diff-tree': POINTER,
    'rev-parse --verify --quiet refs/remotes/origin/main:': 'onbase\n',
    ...over,
  };
}

// open PRs by base, for a run that follows family branches
const byBase = (lists) => ({ base }) => lists[base] || [];

const PR5 = { number: 5, head: { ref: 'issue-5', sha: 'head5', repo: { full_name: 'kubed-io/x' } } };

function setup({ prs = [PR5], behind = 1, updateBranch = {}, routes = {}, files = {}, api = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-update-'));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(root, f), text);
  const github = fake.github({
    // a list for main, none on any other base; or by base, as a function
    'pulls.list': typeof prs === 'function' ? prs : ({ base }) => (base === 'main' ? prs : []),
    'repos.compareCommitsWithBasehead': { behind_by: behind },
    'pulls.updateBranch': updateBranch,
    'git.createBlob': { sha: 'sent' },
    'git.createTree': { sha: 'tree5' },
    'git.createCommit': { sha: 'merge5' },
    'git.updateRef': {},
    ...api,
  });
  github.paginate = async (fn, params) => (await fn(params)).data;
  const exec = git(routes);
  const go = (over = {}) => pr.update({ github, core: fake.core(), exec, owner: 'kubed-io', repo: 'x', base: 'main', root, env: {}, ...over });
  return { root, github, exec, go };
}

const refused = () => Object.assign(new Error('merge conflict between base and head'), { status: 422 });
const called = (t, name) => t.github.calls.filter((c) => c.name === name);
const ran = (t, start) => t.exec.calls.filter((c) => c.startsWith(start));

test('a PR whose head already has the base is current, and nothing is asked of it', async () => {
  const t = setup({ behind: 0 });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'current' }]);
  assert.equal(called(t, 'repos.compareCommitsWithBasehead')[0].params.basehead, 'main...head5');
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
  assert.deepEqual(ran(t, 'fetch'), []);
});

test("GitHub's update-branch, from the head it was at, is the update when it takes", async () => {
  const t = setup();
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'updated' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch')[0].params, { owner: 'kubed-io', repo: 'x', pull_number: 5, expected_head_sha: 'head5' });
  assert.deepEqual(ran(t, 'fetch'), []);
});

test("a docs pointer conflict moves the pointer to the wiki's head, which holds both sides", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'merged & resolved: pointer' }]);
  assert.ok(ran(t, `fetch --no-tags --quiet ${WIKI} HEAD`).length);
  assert.deepEqual(ran(t, 'merge-base --is-ancestor').slice(1), ['merge-base --is-ancestor a11ce wikihead', 'merge-base --is-ancestor b0b wikihead']);
  assert.deepEqual(ran(t, 'update-index'), ['update-index --cacheinfo 160000,wikihead,docs']);
  // the commit is GitHub's, so it is signed: nothing is committed or pushed from the checkout
  assert.deepEqual([...ran(t, 'commit'), ...ran(t, 'push')], []);
  assert.deepEqual(called(t, 'git.createTree')[0].params, { owner: 'kubed-io', repo: 'x', base_tree: 'htree',
    tree: [{ path: 'docs', mode: '160000', type: 'commit', sha: 'wikihead' }] });
  assert.deepEqual(called(t, 'git.createCommit')[0].params, { owner: 'kubed-io', repo: 'x',
    message: "Merge main into issue-5: the docs pointer at the wiki's head", tree: 'tree5', parents: ['head5', 'base5'] });
  assert.deepEqual(called(t, 'git.updateRef')[0].params, { owner: 'kubed-io', repo: 'x', ref: 'heads/issue-5', sha: 'merge5', force: false });
  assert.deepEqual(called(t, 'git.createBlob'), []);
});

test("a blob the base has is named, not sent; one only the merge made is sent; a deleted path goes", async () => {
  const rows = POINTER + diff('100644', '100644', 'onbase', 'M', 'src/base.py') + diff('100644', '100644', 'merged', 'M', 'src/both.py')
    + diff('100644', '000000', '0000000', 'D', 'old.txt');
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS, { 'diff-tree': rows }), files: {} });
  fs.mkdirSync(path.join(t.root, 'src'));
  fs.writeFileSync(path.join(t.root, 'src', 'both.py'), 'merged\n');
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'merged & resolved: pointer' }]);
  assert.deepEqual(called(t, 'git.createBlob').map((c) => c.params.content), [Buffer.from('merged\n').toString('base64')]);
  assert.deepEqual(called(t, 'git.createTree')[0].params.tree, [
    { path: 'docs', mode: '160000', type: 'commit', sha: 'wikihead' },
    { path: 'src/base.py', mode: '100644', type: 'blob', sha: 'onbase' },
    { path: 'src/both.py', mode: '100644', type: 'blob', sha: 'sent' },
    { path: 'old.txt', mode: '100644', type: 'blob', sha: null },
  ]);
});

test("a tree GitHub builds differently from the merge's is the PR's failure, and no commit is made", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS), api: { 'git.createTree': { sha: 'other' } } });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: "failed: the tree GitHub built (other) is not the merge's (tree5)" }]);
  assert.deepEqual(called(t, 'git.createCommit'), []);
});

// the wiki's head holds only the PR's side: the base's is on its own wiki branch now
const NOT_HELD = { 'merge-base --is-ancestor b0b': [1, ''] };
const COMMIT_TREE = '-c user.name=pr-update -c user.email=pr-update@users.noreply.github.com commit-tree';
const MERGE_TREE = '-c merge.conflictStyle=merge merge-tree';

test("a pointer side the wiki's head does not hold is merged with the other on the PR's own wiki branch, and pointed at", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS, { ...NOT_HELD, [MERGE_TREE]: 'mtree\0', [COMMIT_TREE]: 'wikimerge\n' }) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'merged & resolved: pointer' }]);
  assert.deepEqual(ran(t, `fetch --no-tags --quiet ${WIKI} a11ce`), [`fetch --no-tags --quiet ${WIKI} a11ce b0b`]);
  // the two sides as refs named for their branches, which label any markers, then dropped
  assert.deepEqual(ran(t, MERGE_TREE), [`${MERGE_TREE} --write-tree --name-only -z wiki/issue-5 wiki/main`]);
  assert.deepEqual(ran(t, 'update-ref'), ['update-ref refs/wiki/issue-5 a11ce', 'update-ref refs/wiki/main b0b',
    'update-ref -d refs/wiki/issue-5', 'update-ref -d refs/wiki/main']);
  assert.deepEqual(ran(t, COMMIT_TREE), [`${COMMIT_TREE} mtree -p a11ce -p b0b -m Merge the base's wiki into issue-5`]);
  // to the PR's own wiki branch, never forced, never to master
  assert.deepEqual(ran(t, 'push'), [`push --quiet ${WIKI} wikimerge:refs/heads/issue-5`]);
  assert.deepEqual(ran(t, 'update-index'), ['update-index --cacheinfo 160000,wikimerge,docs']);
  assert.equal(called(t, 'git.createCommit')[0].params.message, "Merge main into issue-5: the docs pointer at a merge of both sides' wiki");
});

test("a wiki merge whose push is refused (the PR's wiki branch moved) is left for the PR's agent", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS, { ...NOT_HELD, [MERGE_TREE]: 'mtree\0', [COMMIT_TREE]: 'wikimerge\n',
    push: [1, '', ' ! [rejected] wikimerge -> issue-5 (non-fast-forward)'] }) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'needs its agent: docs (dispatched)' }]);
  assert.deepEqual(ran(t, 'update-index'), []);
  assert.deepEqual(called(t, 'git.createCommit'), []);
});

test("a pointer the wiki's head does not hold and that will not merge is left for the PR's agent, and nothing is pushed", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS, { ...NOT_HELD, [MERGE_TREE]: [1, 'mtree\0'] }) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'needs its agent: docs (dispatched)' }]);
  assert.deepEqual(called(t, 'repos.createDispatchEvent').map((c) => c.params), [{ owner: 'kubed-io', repo: 'x', event_type: 'agent-code',
    client_payload: { pull_request: 5, reason: 'conflict', base: 'main', paths: 'docs' } }]);
  assert.deepEqual(ran(t, 'update-index'), []);
  assert.deepEqual(ran(t, 'merge --abort'), ['merge --abort']);
  assert.deepEqual(called(t, 'git.createCommit'), []);
});

const CHANGELOG = [
  '# Changelog', '', '## [Unreleased]', '', '### Added', '',
  '<<<<<<< HEAD', '- the PR’s entry', '- shared entry', '=======', '- main’s entry', '- shared entry', '>>>>>>> refs/remotes/origin/main',
  '', '### Fixed', '',
  '<<<<<<< HEAD', '- the PR’s fix', '||||||| merged common ancestors', '- old fix', '=======', '- main’s fix', '>>>>>>> refs/remotes/origin/main',
  '', '## [1.0.0]', '', '- untouched', '',
].join('\n');

test("the changelog's conflict hunks keep the base's lines, then the PR's; the rest of the file is untouched", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted([...DOCS, ...LOG], { 'diff-tree': POINTER + diff('100644', '100644', 'u1', 'M', 'CHANGELOG.md') }), files: { 'CHANGELOG.md': CHANGELOG } });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'merged & resolved: pointer, changelog' }]);
  assert.equal(fs.readFileSync(path.join(t.root, 'CHANGELOG.md'), 'utf8'), [
    '# Changelog', '', '## [Unreleased]', '', '### Added', '',
    '- main’s entry', '- shared entry', '- the PR’s entry',
    '', '### Fixed', '',
    '- main’s fix', '- the PR’s fix',
    '', '## [1.0.0]', '', '- untouched', '',
  ].join('\n'));
  assert.deepEqual(ran(t, 'add'), ['add -- CHANGELOG.md']);
  assert.match(called(t, 'git.createCommit')[0].params.message, /: the docs pointer at the wiki's head; CHANGELOG\.md's entries from both$/);
  // the union is the merge's own blob: sent, as the file the checkout holds
  assert.equal(Buffer.from(called(t, 'git.createBlob')[0].params.content, 'base64').toString(), fs.readFileSync(path.join(t.root, 'CHANGELOG.md'), 'utf8'));
});

test('a hunk cut off, or no hunk at all, is no union', () => {
  assert.equal(pr.unionHunks('a\n<<<<<<< HEAD\nb\n=======\nc\n'), null);
  assert.equal(pr.unionHunks('a\nb\n'), null);
});

test("any other conflict aborts the merge: the PR's agent's, named, even beside a pointer that would resolve", async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted([...DOCS, ...OTHER]) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'needs its agent: src/x.py (dispatched)' }]);
  assert.equal(called(t, 'repos.createDispatchEvent')[0].params.client_payload.paths, 'src/x.py');
  assert.deepEqual(ran(t, 'merge --abort'), ['merge --abort']);
  assert.deepEqual(called(t, 'git.createCommit'), []);
});

test("a conflict on a PR that is not an agent's (another head prefix) is only its row: nothing is dispatched", async () => {
  const human = { ...PR5, head: { ...PR5.head, ref: 'fix-typo' } };
  const t = setup({ prs: [human], updateBranch: refused(), routes: conflicted(OTHER) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'fix-typo', result: 'needs its agent: src/x.py' }]);
  assert.deepEqual(called(t, 'repos.createDispatchEvent'), []);
});

test('a branch the agent committed to meanwhile is not a fast-forward: it is moved, for the next merge', async () => {
  const notFF = Object.assign(new Error('Update is not a fast forward'), { status: 422 });
  const t = setup({ updateBranch: refused(), routes: conflicted(DOCS), api: { 'git.updateRef': notFF } });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'moved during the update; next merge retries' }]);
  assert.equal(called(t, 'git.updateRef')[0].params.force, false);
});

test("one PR's failure is its row; the others are still updated, and a fork's PR is not touched", async () => {
  const fork = { number: 7, head: { ref: 'main', sha: 'f', repo: { full_name: 'someone/x' } } };
  const six = { number: 6, head: { ref: 'issue-6', sha: 'head6', repo: { full_name: 'kubed-io/x' } } };
  const t = setup({ prs: [PR5, fork, six], updateBranch: ({ pull_number: n }) => (n === 5 ? Object.assign(new Error('Server Error'), { status: 500 }) : {}) });
  assert.deepEqual(await t.go(), [
    { number: 5, branch: 'issue-5', result: 'failed: Server Error' },
    { number: 6, branch: 'issue-6', result: 'updated' },
  ]);
});

test('the base is fetched whole once in a shallow checkout, and the checkout is put back where it was', async () => {
  const six = { number: 6, head: { ref: 'issue-6', sha: 'head6', repo: { full_name: 'kubed-io/x' } } };
  const t = setup({ prs: [PR5, six], updateBranch: refused(), routes: conflicted(DOCS, { 'rev-parse --is-shallow-repository': 'true\n', 'symbolic-ref': 'main\n' }) });
  await t.go();
  const fetches = ran(t, 'fetch --no-tags --quiet');
  assert.match(fetches[0], /^fetch --no-tags --quiet --unshallow origin \+refs\/heads\/main:refs\/remotes\/origin\/main \+refs\/heads\/issue-5:/);
  assert.equal(fetches.filter((f) => f.includes('--unshallow')).length, 1);
  assert.equal(fetches.filter((f) => f.includes(WIKI)).length, 1);
  assert.equal(t.exec.calls.at(-1), '-c advice.detachedHead=false checkout --quiet --force main');
});

test('the summary is a table of every PR and what became of it', () => {
  assert.equal(pr.table('main', [{ number: 5, branch: 'issue-5', result: 'needs its agent: a|b' }]),
    '### Open PRs on `main`\n\n| PR | Branch | Result |\n|---|---|---|\n| #5 | `issue-5` | needs its agent: a\\|b |\n');
});

test('no token is a setup error: the job fails', async () => {
  delete process.env.TOKEN;
  await assert.rejects(pr.run({ github: fake.github(), context: fake.context(), core: fake.core(), exec: git({}) }), /no token/);
});

test("git authenticates with the App's token only: a header the checkout persisted is dropped first", () => {
  const env = pr.authEnv(fake.core(), 't0ken');
  assert.equal(env.GIT_CONFIG_COUNT, '2');
  assert.equal(env.GIT_CONFIG_VALUE_0, '');
  assert.equal(env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_KEY_1);
  assert.equal(env.GIT_CONFIG_VALUE_1, `AUTHORIZATION: basic ${Buffer.from('x-access-token:t0ken').toString('base64')}`);
});

// a family's branch that changed a workflow: the App's token has no `workflows`, so no
// update-branch and no merge here can take it (quick-mcp #32 waited for a hand merge)
const PR15 = { number: 32, head: { ref: 'issue-15', sha: 'head15', repo: { full_name: 'kubed-io/x' } } };
const lintChanged = ({ basehead }) => (basehead === 'head15...issue-12'
  ? { ahead_by: 1, files: [{ filename: 'src/x.py', sha: 'b1' }, { filename: '.github/workflows/lint.yml', sha: 'ee31' }] }
  : { behind_by: 1 });

test('a base that changed a workflow is left for a person: the PR is told once, and nothing is tried', async () => {
  const t = setup({ prs: byBase({ 'issue-12': [PR15] }), api: { 'repos.compareCommitsWithBasehead': lintChanged, 'issues.listComments': [], 'issues.createComment': {} } });
  assert.deepEqual(await t.go({ base: 'issue-12' }), [{ number: 32, branch: 'issue-15', result: 'needs a person: .github/workflows/lint.yml (asked)' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
  assert.deepEqual(t.exec.calls.filter((c) => !c.startsWith('symbolic-ref') && !c.startsWith('rev-parse')), []);
  assert.deepEqual(called(t, 'repos.createDispatchEvent'), []);
  const [asked] = called(t, 'issues.createComment');
  assert.equal(asked.params.issue_number, 32);
  assert.match(asked.params.body, /^<!-- pr-update: workflows issue-12 \.github\/workflows\/lint\.yml@ee31 -->\n/);
  assert.match(asked.params.body, /A person must merge `issue-12` into `issue-15`.*`\.github\/workflows\/lint\.yml`/);
});

test('a PR already told about that workflow change is not told again', async () => {
  const told = [{ body: '<!-- pr-update: workflows issue-12 .github/workflows/lint.yml@ee31 -->\nA person must merge' }];
  const t = setup({ prs: byBase({ 'issue-12': [PR15] }), api: { 'repos.compareCommitsWithBasehead': lintChanged, 'issues.listComments': told, 'issues.createComment': {} } });
  assert.deepEqual(await t.go({ base: 'issue-12' }), [{ number: 32, branch: 'issue-15', result: 'needs a person: .github/workflows/lint.yml (asked before)' }]);
  assert.deepEqual(called(t, 'issues.createComment'), []);
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
});

test("a workflow change on the base of a PR that is not an agent's is only its row", async () => {
  const mine = { ...PR15, head: { ...PR15.head, ref: 'feat/x' } };
  const t = setup({ prs: byBase({ 'issue-12': [mine] }), api: { 'repos.compareCommitsWithBasehead': lintChanged, 'issues.createComment': {} } });
  assert.deepEqual(await t.go({ base: 'issue-12' }), [{ number: 32, branch: 'feat/x', result: 'needs a person: .github/workflows/lint.yml' }]);
  assert.deepEqual(called(t, 'issues.createComment'), []);
});

test('a base whose changes are not workflows is updated as before', async () => {
  const t = setup({ prs: byBase({ 'issue-12': [PR15] }), api: { 'repos.compareCommitsWithBasehead': ({ basehead }) => (basehead.startsWith('head15...') ? { ahead_by: 1, files: [{ filename: 'src/x.py', sha: 'b1' }] } : { behind_by: 1 }) } });
  assert.deepEqual(await t.go({ base: 'issue-12' }), [{ number: 32, branch: 'issue-15', result: 'updated' }]);
});

// main's update moves a family's branch (its PR to main): the sub-issue PRs into it follow
const FAMILY = { number: 16, head: { ref: 'issue-16', sha: 'head16', repo: { full_name: 'kubed-io/x' } } };
const SUB = { number: 31, head: { ref: 'issue-28', sha: 'head28', repo: { full_name: 'kubed-io/x' } } };

test("a family's branch that main's update moved brings its sub-issue PRs up to date, in rows of their own", async () => {
  const t = setup({ prs: byBase({ main: [FAMILY], 'issue-16': [SUB] }) });
  assert.deepEqual(await t.go(), [
    { number: 16, branch: 'issue-16', result: 'updated' },
    { number: 31, branch: 'issue-28', result: 'updated', base: 'issue-16' },
  ]);
  assert.deepEqual(called(t, 'pulls.list').map((c) => c.params.base), ['main', 'issue-16', 'issue-28']);
  assert.deepEqual(called(t, 'pulls.updateBranch').map((c) => c.params.pull_number), [16, 31]);
});

test('a family branch that did not move, or a head that is no family branch, is not followed', async () => {
  const other = { number: 7, head: { ref: 'feat/x', sha: 'h7', repo: { full_name: 'kubed-io/x' } } };
  const t = setup({ prs: byBase({ main: [FAMILY, other], 'issue-16': [SUB], 'feat/x': [SUB] }), behind: 0 });
  await t.go();
  assert.deepEqual(called(t, 'pulls.list').map((c) => c.params.base), ['main']);
  const u = setup({ prs: byBase({ main: [other], 'feat/x': [SUB] }) });
  await u.go();
  assert.deepEqual(called(u, 'pulls.list').map((c) => c.params.base), ['main']);
});

test('a cycle of bases is followed once each: no base is updated twice in a run', async () => {
  const back = { number: 40, head: { ref: 'issue-16', sha: 'head16', repo: { full_name: 'kubed-io/x' } } };
  const into = { number: 41, head: { ref: 'issue-28', sha: 'head28', repo: { full_name: 'kubed-io/x' } } };
  const t = setup({ prs: byBase({ main: [FAMILY], 'issue-16': [into], 'issue-28': [back] }) });
  const rows = await t.go();
  assert.deepEqual(called(t, 'pulls.list').map((c) => c.params.base), ['main', 'issue-16', 'issue-28']);
  assert.deepEqual(rows.map((r) => `${r.base || 'main'}#${r.number}`), ['main#16', 'issue-16#41', 'issue-28#40']);
});

test("a workflow change on a followed family branch is a person's merge there too, asked once", async () => {
  const api = {
    'repos.compareCommitsWithBasehead': ({ basehead }) => (basehead === 'head28...issue-16'
      ? { ahead_by: 1, files: [{ filename: '.github/workflows/lint.yml', sha: 'ee31' }] } : { behind_by: 1, files: [] }),
    'issues.listComments': [], 'issues.createComment': {},
  };
  const t = setup({ prs: byBase({ main: [FAMILY], 'issue-16': [SUB] }), api });
  assert.deepEqual(await t.go(), [
    { number: 16, branch: 'issue-16', result: 'updated' },
    { number: 31, branch: 'issue-28', result: 'needs a person: .github/workflows/lint.yml (asked)', base: 'issue-16' },
  ]);
  assert.deepEqual(called(t, 'issues.createComment').map((c) => c.params.issue_number), [31]);
  assert.deepEqual(called(t, 'pulls.updateBranch').map((c) => c.params.pull_number), [16]);
});

test('the summary has a table for each base a run updated', () => {
  const md = pr.summaryOf('main', [{ number: 16, branch: 'issue-16', result: 'updated' }, { number: 31, branch: 'issue-28', result: 'updated', base: 'issue-16' }]);
  assert.match(md, /### Open PRs on `main`[\s\S]*\| #16 \| `issue-16` \| updated \|[\s\S]*### Open PRs on `issue-16`[\s\S]*\| #31 \| `issue-28` \| updated \|/);
});

// in-progress runs, and each run's jobs, as the Actions API lists them
const runs = (list) => ({
  'actions.listWorkflowRunsForRepo': list.map(({ jobs: _, ...run }) => run),
  'actions.listJobsForWorkflowRun': ({ run_id: id }) => list.find((r) => r.id === id).jobs,
});
const job = (name, status = 'in_progress') => ({ name, status });

test('a PR with a live agent turn is left alone, so its commit never meets a moved branch', async () => {
  // selenium-flow #215: an update merged main into the branch mid-turn, and the turn's commit was refused
  const t = setup({ api: runs([{ id: 11, name: '🛠️ Agent · Pull Request', jobs: [job('Agent / Route', 'completed'), job('Agent / Code · #5')] }]) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'deferred: a live turn (run 11)' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
  assert.deepEqual(ran(t, 'fetch'), []);
});

test("another PR's turn, a finished job, a run that isn't an agent's, or this run itself defers nothing", async () => {
  const list = [
    { id: 11, name: '🛠️ Agent · Pull Request', jobs: [job('Agent / Code · #7'), job('Agent / Plan · #5', 'completed')] },
    { id: 12, name: '🔀 PR', jobs: [job('Checks · #5')] },
    { id: 13, name: '🧭 Agent · Issue', jobs: [job('Agent / Up to Date · #5')] },
  ];
  const t = setup({ api: runs(list) });
  assert.deepEqual(await t.go({ self: 13 }), [{ number: 5, branch: 'issue-5', result: 'updated' }]);
  assert.equal(called(t, 'actions.listJobsForWorkflowRun').some((c) => c.params.run_id === 13), false);
});

test("a turn on the issue a family's branch is for defers that branch's PR", async () => {
  const family = { number: 95, head: { ref: 'issue-80', sha: 'head95', repo: { full_name: 'kubed-io/x' } } };
  const t = setup({ prs: [family], api: runs([{ id: 21, name: '🧭 Agent · Issue', jobs: [job('Agent / Issue · #80')] }]) });
  assert.deepEqual(await t.go(), [{ number: 95, branch: 'issue-80', result: 'deferred: a live turn (run 21)' }]);
});

test('runs that cannot be read defer nothing, with a warning', async () => {
  const t = setup({ api: { 'actions.listWorkflowRunsForRepo': Object.assign(new Error('Resource not accessible'), { status: 403 }) } });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'updated' }]);
});

test('only: one PR of the base is brought up to date, and no other', async () => {
  const other = { number: 6, head: { ref: 'issue-6', sha: 'head6', repo: { full_name: 'kubed-io/x' } } };
  const t = setup({ prs: [PR5, other] });
  assert.deepEqual(await t.go({ only: '6' }), [{ number: 6, branch: 'issue-6', result: 'updated' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch').map((c) => c.params.pull_number), [6]);
});

test("an old turn's thread is the number at the end of its job's name only", () => {
  const run = { name: '🛠️ Agent · Pull Request' };
  assert.equal(pr.threadOf(run, { name: 'Agent / Code · #15' }), '15');
  assert.equal(pr.threadOf(run, { name: '#5 in the middle · x' }), null);
  assert.equal(pr.threadOf({ name: '🔀 PR' }, { name: 'Checks · #15' }), null);
});

// agent.yml's run: its title names the agent and its thread, its one job is plainly `Agent`
const turnOf = (thread, over = {}) => ({ id: 51, name: `agent x/${thread} turn c2909550-ff06 · line`, event: 'repository_dispatch', jobs: [job('Agent')], ...over });

test("a new turn's thread is in its run's title, with a turn id or without, and only on a dispatch", () => {
  const thread = (name, event = 'repository_dispatch') => pr.threadOf({ name, event }, { name: 'Agent' });
  assert.equal(thread('agent x/code-5 turn c2909550-ff06 · code-x-5'), '5');
  assert.equal(thread('agent x/spec-writer-12 · spec-writer-x-12', 'workflow_dispatch'), '12');
  assert.equal(thread('agent x/health · health-x'), null);
  // any other run is titled by its commit or its PR, which anyone may word so
  assert.equal(thread('agent x/code-5 · code-x-5', 'pull_request'), null);
});

test("a new turn on the issue defers its branch's PR; under the old event nothing is sent, which would start a turn", async () => {
  const t = setup({ api: runs([turnOf('code-5')]) });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'deferred: a live turn (run 51)' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
  assert.deepEqual(called(t, 'repos.createDispatchEvent'), []);
});

test("a new turn still waiting in its line, or on another issue, defers nothing", async () => {
  const t = setup({ api: runs([turnOf('code-5', { jobs: [job('Agent', 'pending')] }), turnOf('code-7', { id: 52 })]) });
  assert.deepEqual(await t.go({ event: 'branch-update' }), [{ number: 5, branch: 'issue-5', result: 'updated' }]);
  assert.equal(called(t, 'actions.listWorkflowRunsForRepo')[0].params.status, 'in_progress');
  assert.deepEqual(called(t, 'repos.createDispatchEvent'), []);
});

// `branch-update`: one dispatch for each agent's PR that needs something
const sent = (t) => called(t, 'repos.createDispatchEvent').map((c) => c.params);
const compared = (files = []) => ({ basehead }) => (basehead.startsWith('main...') ? { behind_by: 1, base_commit: { sha: 'base5' } } : { files });
const LINT = { filename: '.github/workflows/lint.yml', sha: 'ee31' };

test('branch-update, behind: a PR with a live turn is not merged, and the turn is told by a dispatch', async () => {
  const t = setup({ api: { ...runs([turnOf('code-5')]), 'repos.compareCommitsWithBasehead': compared() } });
  assert.deepEqual(await t.go({ event: 'branch-update' }), [{ number: 5, branch: 'issue-5', result: 'deferred: a live turn (run 51) (dispatched)' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
  assert.deepEqual(sent(t), [{ owner: 'kubed-io', repo: 'x', event_type: 'branch-update',
    client_payload: { pull_request: 5, branch: 'issue-5', base: 'main', base_sha: 'base5', head_sha: 'head5', state: 'behind', paths: '' } }]);
});

test('branch-update, conflict: the paths, and the two commits that conflict', async () => {
  const t = setup({ updateBranch: refused(), routes: conflicted([...DOCS, ...OTHER]) });
  assert.deepEqual(await t.go({ event: 'branch-update' }), [{ number: 5, branch: 'issue-5', result: 'needs its agent: src/x.py (dispatched)' }]);
  assert.deepEqual(sent(t).map((d) => d.client_payload), [
    { pull_request: 5, branch: 'issue-5', base: 'main', base_sha: 'base5', head_sha: 'head5', state: 'conflict', paths: 'src/x.py' }]);
});

test('branch-update, workflows: a person is asked as before, and it is sent', async () => {
  const t = setup({ api: { 'repos.compareCommitsWithBasehead': compared([LINT]), 'issues.listComments': [], 'issues.createComment': {} } });
  assert.deepEqual(await t.go({ event: 'branch-update' }), [{ number: 5, branch: 'issue-5', result: 'needs a person: .github/workflows/lint.yml (asked) (dispatched)' }]);
  assert.equal(called(t, 'issues.createComment').length, 1);
  assert.deepEqual(sent(t).map((d) => d.client_payload), [
    { pull_request: 5, branch: 'issue-5', base: 'main', base_sha: 'base5', head_sha: 'head5', state: 'workflows', paths: '.github/workflows/lint.yml' }]);
});

test('branch-update, workflows under a live turn: the turn could not push that merge, so it is not told behind, and no person is asked to merge under it', async () => {
  const t = setup({ api: { ...runs([turnOf('code-5')]), 'repos.compareCommitsWithBasehead': compared([LINT]) } });
  assert.deepEqual(await t.go({ event: 'branch-update' }), [{ number: 5, branch: 'issue-5', result: 'needs a person: .github/workflows/lint.yml, after a live turn (run 51) (dispatched)' }]);
  assert.deepEqual(called(t, 'issues.createComment'), []);
  assert.deepEqual(sent(t).map((d) => d.client_payload.state), ['workflows']);
});

test("branch-update: nothing for a PR that is current, brought up to date, or not an agent's", async () => {
  const human = { ...PR5, head: { ...PR5.head, ref: 'fix-typo' } };
  for (const t of [
    setup({ behind: 0 }),
    setup(),
    setup({ updateBranch: refused(), routes: conflicted(DOCS) }),
    setup({ prs: [human], updateBranch: refused(), routes: conflicted(OTHER) }),
  ]) {
    await t.go({ event: 'branch-update' });
    assert.deepEqual(sent(t), []);
  }
});

test('an event type nobody listens for is a setup error', async (t) => {
  t.mock.property(process, 'env', { TOKEN: 't', BASE: 'main', EVENT_TYPE: 'branch-updated' });
  await assert.rejects(pr.run({ github: fake.github({}), context: { repo: { owner: 'kubed-io', repo: 'x' } }, core: fake.core(), exec: git({}) }), /event-type/);
});

// quick-mcp #55/#56: main released 0.4.0, rolling [Unreleased] into a dated section, and a
// merge into the PRs left their entries under the new version heading
const RELEASED = ['# Changelog', '', '## [Unreleased]', '', '## [0.4.0] - 2026-11-26', '', '### Added', '', '- released add', '',
  '### Changed', '', '- released change', '', '## [0.3.0]', '', '- old', ''].join('\n');
const PR_LOG = ['# Changelog', '', '## [Unreleased]', '', '### Added', '', '- released add', '- the PR’s add', '', '### Fixed', '',
  '- the PR’s fix', '  that continues', '', '## [0.3.0]', '', '- old', ''].join('\n');

test("placeUnreleased: after a release, the PR's own entries go back under [Unreleased], and the released section is the base's", () => {
  assert.equal(pr.placeUnreleased(RELEASED, PR_LOG), ['# Changelog', '', '## [Unreleased]', '', '### Added', '', '- the PR’s add', '',
    '### Fixed', '', '- the PR’s fix', '  that continues', '', '## [0.4.0] - 2026-11-26', '', '### Added', '', '- released add', '',
    '### Changed', '', '- released change', '', '## [0.3.0]', '', '- old', ''].join('\n'));
});

test("placeUnreleased: the base's own unreleased entries come first, its subsections in Keep a Changelog's order", () => {
  const base = ['## [Unreleased]', '', '### Fixed', '', '- main’s fix', '', '## [1.0.0]', '', '- shipped', ''].join('\n');
  const head = ['## [Unreleased]', '', '### Fixed', '', '- the PR’s fix', '', '### Added', '', '- the PR’s add', '- shipped', '', '## [1.0.0]', '', '- shipped', ''].join('\n');
  assert.equal(pr.placeUnreleased(base, head), ['## [Unreleased]', '', '### Added', '', '- the PR’s add', '', '### Fixed', '',
    '- main’s fix', '- the PR’s fix', '', '## [1.0.0]', '', '- shipped', ''].join('\n'));
  assert.equal(pr.placeUnreleased('# no section', head), null);
});

test('both sides changed the changelog: no update-branch, and the merge here places the entries', async () => {
  const files = [{ filename: 'CHANGELOG.md' }];
  const t = setup({
    api: { 'repos.compareCommitsWithBasehead': ({ basehead }) => (basehead === 'main...head5' ? { behind_by: 1, files } : { files }) },
    routes: {
      'merge-base --is-ancestor refs/remotes/origin/main': [1, ''],
      'rev-parse refs/remotes/origin/': 'head5\n',
      'rev-parse refs/remotes/origin/main': 'base5\n',
      'rev-parse head5^{tree}': 'htree\n',
      'write-tree': 'tree5\n',
      'diff-tree': diff('100644', '100644', 'u1', 'M', 'CHANGELOG.md'),
      'show refs/remotes/origin/main:CHANGELOG.md': RELEASED,
      'show head5:CHANGELOG.md': PR_LOG,
    },
    // what git's own merge left: the PR's lines under the released heading
    files: { 'CHANGELOG.md': RELEASED.replace('- released add', '- released add\n- the PR’s add') },
  });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'merged & resolved: changelog' }]);
  assert.deepEqual(called(t, 'pulls.updateBranch'), []);
  assert.equal(fs.readFileSync(path.join(t.root, 'CHANGELOG.md'), 'utf8'), pr.placeUnreleased(RELEASED, PR_LOG));
  assert.deepEqual(ran(t, 'add'), ['add -- CHANGELOG.md']);
});

test("only the PR changed the changelog: GitHub's update-branch, as before", async () => {
  const t = setup({ api: { 'repos.compareCommitsWithBasehead': ({ basehead }) => (basehead === 'main...head5' ? { behind_by: 1, files: [{ filename: 'CHANGELOG.md' }] } : { files: [{ filename: 'src/x.py' }] }) } });
  assert.deepEqual(await t.go(), [{ number: 5, branch: 'issue-5', result: 'updated' }]);
});

// the `conflict` label: what a listener reads off the pull request itself
const labelled = (...names) => ({ ...PR5, labels: names.map((name) => ({ name })) });
const labelCalls = (t) => t.github.calls.filter((c) => /issues\.(createLabel|addLabels|removeLabel)$/.test(c.name)).map((c) => c.name);
const on = { label: 'conflict' };
const stuck = (over = {}) => setup({ updateBranch: refused(), routes: conflicted(OTHER), ...over });

test("a conflict labels an agent's PR, the label created first where the repository lacks it", async () => {
  const t = stuck();
  assert.deepEqual(await t.go(on), [{ number: 5, branch: 'issue-5', result: 'needs its agent: src/x.py (dispatched)' }]);
  assert.deepEqual(labelCalls(t), ['issues.createLabel', 'issues.addLabels']);
  assert.equal(called(t, 'issues.createLabel')[0].params.name, 'conflict');
  assert.deepEqual(called(t, 'issues.addLabels')[0].params, { owner: 'kubed-io', repo: 'x', issue_number: 5, labels: ['conflict'] });
});

test('a label the repository already has is added all the same, and one the PR has is not added again', async () => {
  const exists = Object.assign(new Error('Validation Failed: already_exists'), { status: 422 });
  const made = stuck({ api: { 'issues.createLabel': exists } });
  await made.go(on);
  assert.deepEqual(labelCalls(made), ['issues.createLabel', 'issues.addLabels']);
  const has = stuck({ prs: [labelled('Conflict')] });
  await has.go(on);
  assert.deepEqual(labelCalls(has), []);
});

test('with no label given, nothing is labelled or unlabelled', async () => {
  for (const t of [stuck(), stuck({ prs: [labelled('conflict')] }), setup({ prs: [labelled('conflict')] })]) {
    await t.go();
    assert.deepEqual(labelCalls(t), []);
  }
  const action = fs.readFileSync(path.join(__dirname, '..', '..', 'action.yml'), 'utf8');
  assert.match(action, /\n  label:\n[\s\S]*?default: ''\n  event-type:/);
});

test('the label comes off a PR that is current, updated or merged here', async () => {
  for (const over of [{ behind: 0 }, {}, { updateBranch: refused(), routes: conflicted(DOCS) }]) {
    const t = setup({ prs: [labelled('agent', 'conflict')], ...over });
    await t.go(on);
    assert.deepEqual(labelCalls(t), ['issues.removeLabel']);
    assert.deepEqual(called(t, 'issues.removeLabel')[0].params, { owner: 'kubed-io', repo: 'x', issue_number: 5, name: 'conflict' });
    const bare = setup(over);
    await bare.go(on);
    assert.deepEqual(labelCalls(bare), []);
  }
});

test('where nothing was learned about a conflict the label stays as it is: a live turn, a workflow change GitHub says nothing of, a branch that moved', async () => {
  const notFF = Object.assign(new Error('Update is not a fast forward'), { status: 422 });
  const cases = [
    { api: runs([turnOf('code-5')]) },
    { api: { 'repos.compareCommitsWithBasehead': compared([LINT]), 'issues.listComments': [], 'issues.createComment': {}, 'pulls.get': { mergeable: null } } },
    { updateBranch: refused(), routes: conflicted(DOCS), api: { 'git.updateRef': notFF } },
    { updateBranch: Object.assign(new Error('Server Error'), { status: 500 }) },
  ];
  for (const over of cases) {
    for (const prs of [[PR5], [labelled('conflict')]]) {
      const t = setup({ prs, ...over });
      await t.go({ ...on, event: 'branch-update', wait: async () => {} });
      assert.deepEqual(labelCalls(t), []);
    }
  }
});

test('a base that changed a workflow labels the PR where GitHub says that the two conflict too, and takes the label off where it says they do not', async () => {
  const world = (mergeable) => ({ 'repos.compareCommitsWithBasehead': compared([LINT]), 'issues.listComments': [], 'issues.createComment': {}, 'pulls.get': mergeable });
  const go = async (prs, mergeable, over = {}) => {
    const t = setup({ prs, api: { ...world(mergeable), ...over } });
    const waits = [];
    const rows = await t.go({ ...on, event: 'branch-update', wait: async (ms) => { waits.push(ms); } });
    assert.match(rows[0].result, /^needs a person: /);
    return { calls: labelCalls(t), waits: waits.length, gets: called(t, 'pulls.get').length };
  };
  assert.deepEqual(await go([PR5], { mergeable: false }), { calls: ['issues.createLabel', 'issues.addLabels'], waits: 0, gets: 1 });
  assert.deepEqual(await go([labelled('conflict')], { mergeable: false }), { calls: [], waits: 0, gets: 1 });
  assert.deepEqual(await go([labelled('conflict')], { mergeable: true }), { calls: ['issues.removeLabel'], waits: 0, gets: 1 });
  assert.deepEqual(await go([PR5], { mergeable: true }), { calls: [], waits: 0, gets: 1 });
  // worked out only once it was asked, and not at all
  let n = 0;
  assert.deepEqual((await go([PR5], () => ({ mergeable: n++ ? false : null }))), { calls: ['issues.createLabel', 'issues.addLabels'], waits: 1, gets: 2 });
  assert.deepEqual(await go([labelled('conflict')], { mergeable: null }), { calls: [], waits: 4, gets: 5 });
  // under a live turn that merge is not asked for, so the label stays as it is
  assert.deepEqual(await go([PR5], { mergeable: false }, runs([turnOf('code-5')])), { calls: [], waits: 0, gets: 0 });
});

test("only an agent's PR is labelled, and an empty label turns it off", async () => {
  const human = { ...PR5, head: { ...PR5.head, ref: 'fix-typo' } };
  for (const [over, go] of [[{ prs: [human] }, {}], [{}, { prefix: '' }], [{}, { label: '' }]]) {
    const t = stuck(over);
    await t.go({ ...on, ...go });
    assert.deepEqual(labelCalls(t), []);
  }
});

test("labelling that fails is a warning, and the PR's row stands", async () => {
  const denied = Object.assign(new Error('Resource not accessible by integration'), { status: 403 });
  const t = stuck({ api: { 'issues.addLabels': denied } });
  assert.deepEqual(await t.go(on), [{ number: 5, branch: 'issue-5', result: 'needs its agent: src/x.py (dispatched)' }]);
  const gone = setup({ prs: [labelled('conflict')], api: { 'issues.removeLabel': Object.assign(new Error('Label does not exist'), { status: 404 }) } });
  assert.deepEqual(await gone.go(on), [{ number: 5, branch: 'issue-5', result: 'updated' }]);
});

const BOTS = ['renovate/lodash-4.x', 'dependabot/npm_and_yarn/lodash-4.17.21']
  .map((ref, i) => ({ number: 8 + i, head: { ref, sha: `bot${i}`, repo: { full_name: 'kubed-io/x' } } }));

test("a bot's branch, which rebases itself, is skipped: nothing is compared, merged or labelled, and one line says why", async () => {
  const t = setup({ prs: BOTS, updateBranch: refused(), routes: conflicted(OTHER) });
  const core = fake.core();
  const lines = [];
  core.info = (line) => lines.push(line);
  const why = (p) => `skipped: a ${p} branch keeps itself up to date`;
  // a prefix that covers them would otherwise label and dispatch
  assert.deepEqual(await t.go({ core, prefix: BOTS[0].head.ref.slice(0, 1), label: 'conflict' }), [
    { number: 8, branch: BOTS[0].head.ref, result: why('renovate/') },
    { number: 9, branch: BOTS[1].head.ref, result: why('dependabot/') },
  ]);
  assert.deepEqual(lines, [`#8 ${BOTS[0].head.ref}: ${why('renovate/')}`, `#9 ${BOTS[1].head.ref}: ${why('dependabot/')}`]);
  assert.deepEqual(t.github.calls.map((c) => c.name), ['pulls.list']);
  assert.deepEqual(ran(t, 'fetch'), []);
});

test('the prefixes skipped are the caller\'s: none given skips nothing, another skips its own', async () => {
  assert.deepEqual((await setup({ prs: BOTS }).go({ skip: '' })).map((r) => r.result), ['updated', 'updated']);
  const t = setup({ prs: [PR5, ...BOTS] });
  assert.deepEqual((await t.go({ skip: ' issue- ,\n renovate/' })).map((r) => r.result), [
    'skipped: a issue- branch keeps itself up to date', 'skipped: a renovate/ branch keeps itself up to date', 'updated']);
});

test("the action skips renovate's and dependabot's branches unless told otherwise", () => {
  const action = fs.readFileSync(path.join(__dirname, '..', '..', 'action.yml'), 'utf8');
  assert.match(action, /\n  skip:\n[\s\S]*?default: renovate\/,dependabot\/\n/);
  assert.match(action, /SKIP: \$\{\{ inputs\.skip \}\}\n/);
});

test("a caller's own App token is used as it is, and none is minted", () => {
  const action = fs.readFileSync(path.join(__dirname, '..', '..', 'action.yml'), 'utf8');
  assert.match(action, /id: app\n\s+if: inputs\.token == ''\n/);
  assert.equal(action.match(/\$\{\{ inputs\.token \|\| steps\.app\.outputs\.token \}\}/g).length, 2);
  assert.doesNotMatch(action, /\$\{\{ steps\.app\.outputs\.token \}\}/);
});
