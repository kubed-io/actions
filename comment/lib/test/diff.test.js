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
const FILES = { files: [{ filename: 'a.py', status: 'modified', patch: '@@ -1 +1,2 @@\n ctx\n+new' }] };
const at = (github, core, sha) => diff.diffAt({ github, core, owner: 'o', repo: 'r', number: 12, sha });

test('the diff at a commit is the PR base to it; with none given, to the PR\'s head', async () => {
  const github = fake.github({ 'pulls.get': PR, 'repos.compareCommitsWithBasehead': FILES });
  assert.deepEqual(await at(github, fake.core(), 'abc'), { sha: 'abc', lineMap: { 'a.py': [1, 2] } });
  assert.deepEqual(await at(github, fake.core(), ''), { sha: 'headsha', lineMap: { 'a.py': [1, 2] } });
  assert.deepEqual(github.calls.filter((c) => c.name.startsWith('repos.')).map((c) => c.params.basehead), ['release/1...abc', 'release/1...headsha']);
});

test('a diff that cannot be read is no map, and a warning', async () => {
  const core = fake.core();
  const github = fake.github({ 'pulls.get': () => fake.notFound() });
  assert.deepEqual(await at(github, core, ''), { sha: '', lineMap: null });
  assert.equal(core.notices.length, 1);
});
