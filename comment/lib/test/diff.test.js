const test = require('node:test');
const assert = require('node:assert/strict');
const diff = require('../diff');
const fake = require('../../../issue-agent/lib/test/fake');

const LINES = { 'a.py': [10, 11, 12, 13, 20] };

test('a comment sits on the diff only when every line of its range is a new-side line of one hunk', () => {
  assert.equal(diff.onDiff({ path: 'a.py', line: 12 }, LINES), true);
  assert.equal(diff.onDiff({ path: 'a.py', line: 13, start_line: 10 }, LINES), true);
  assert.equal(diff.onDiff({ path: 'a.py', line: 20, start_line: 13 }, LINES), false);
  assert.equal(diff.onDiff({ path: 'a.py', line: 15 }, LINES), false);
  assert.equal(diff.onDiff({ path: 'b.py', line: 1 }, LINES), false);
  assert.equal(diff.onDiff({ path: 'a.py', line: 10, start_line: 12 }, LINES), false);
});

test('diffFiles numbers every new-side line, and lists the lines a comment may sit on', () => {
  const files = [
    { filename: 'a.py', status: 'modified', patch: '@@ -10,3 +10,4 @@ def f():\n ctx\n-old\n+new\n+more\n ctx2' },
    { filename: 'img.png', status: 'added' },
  ];
  const { markdown, lineMap } = diff.diffFiles(files);
  assert.deepEqual(lineMap, { 'a.py': [10, 11, 12, 13] });
  assert.ok(markdown.includes('   11 +new'));
  assert.ok(markdown.includes('      -old'));
  assert.ok(markdown.includes('(no textual diff'));
});

test('what is not a comment on a line is left out: no path, no line number, no words', () => {
  const good = { path: 'a.py', line: 1, body: 'x' };
  assert.deepEqual(diff.usable([good, null, 'x', { line: 1, body: 'x' }, { path: 'a.py', line: '1', body: 'x' }, { path: 'a.py', line: 1, body: ' ' }, { path: 'a.py', line: 1, body: 4 }]), [good]);
  assert.deepEqual(diff.usable(undefined), []);
});

const PR = { base: { ref: 'release/1' }, head: { sha: 'headsha' } };
const FILES = [{ filename: 'a.py', status: 'modified', patch: '@@ -1 +1,2 @@\n ctx\n+new' }];
const at = (github, core, sha) => diff.diffAt({ github, core, owner: 'o', repo: 'r', number: 12, sha });

test('the diff at a commit is the PR\'s base to it', async () => {
  const github = fake.github({ 'pulls.get': PR, 'repos.compareCommitsWithBasehead': { files: FILES } });
  assert.deepEqual(await at(github, fake.core(), 'abc'), { sha: 'abc', lineMap: { 'a.py': [1, 2] } });
  assert.equal(github.calls[1].params.basehead, 'release/1...abc');
});

// a comparison needs `contents: read`, which a job that only comments has no other use for
test('with no commit given it is the PR\'s own files, at its head', async () => {
  const github = fake.github({ 'pulls.get': PR, 'pulls.listFiles': FILES });
  assert.deepEqual(await at(github, fake.core(), ''), { sha: 'headsha', lineMap: { 'a.py': [1, 2] } });
  assert.deepEqual(github.calls.map((c) => c.name), ['pulls.get', 'pulls.listFiles']);
});

test('a diff that cannot be read is no map, and a warning', async () => {
  const core = fake.core();
  const github = fake.github({ 'pulls.get': () => fake.notFound() });
  assert.deepEqual(await at(github, core, ''), { sha: '', lineMap: null });
  assert.equal(core.notices.length, 1);
});
