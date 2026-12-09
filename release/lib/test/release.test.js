const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const release = require('../release');
const fake = require('../../../issue-agent/lib/test/fake');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function put(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

const CI = {
  serverUrl: 'https://github.com',
  repository: 'kubed-io/quick-mcp',
  runId: '42',
  workflowRef: 'kubed-io/quick-mcp/.github/workflows/publish.yml@refs/heads/main',
  badges: ['test.yml', 'quality.yml'],
};
const BADGES = [
  '[![Publish](https://github.com/kubed-io/quick-mcp/actions/workflows/publish.yml/badge.svg)](https://github.com/kubed-io/quick-mcp/actions/runs/42)',
  '[![Test](https://github.com/kubed-io/quick-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/kubed-io/quick-mcp/actions/workflows/test.yml)',
  '[![Quality](https://github.com/kubed-io/quick-mcp/actions/workflows/quality.yml/badge.svg)](https://github.com/kubed-io/quick-mcp/actions/workflows/quality.yml)',
];

test('collectFiles: one entry per file across the artifact folders, sorted by name', () => {
  const dir = tmp();
  put(dir, 'b/y.tar.gz', 'tarball bytes');
  put(dir, 'a/x.whl', 'wheel');
  const files = release.collectFiles(dir);
  assert.deepEqual(files.map((f) => [f.name, f.artifact]), [['x.whl', 'a'], ['y.tar.gz', 'b']]);
  for (const f of files) {
    const bytes = fs.readFileSync(f.path);
    assert.ok(path.isAbsolute(f.path));
    assert.equal(f.size, bytes.length);
    assert.equal(f.sha256, sha(bytes));
  }
});

test('collectFiles: a file nested in one of several artifacts is attached', () => {
  const dir = tmp();
  put(dir, 'release-assets-a/x.whl', 'wheel');
  put(dir, 'release-assets-b/docs/readme.md', 'nested');
  assert.deepEqual(release.collectFiles(dir).map((f) => [f.name, f.artifact]), [['readme.md', 'release-assets-b'], ['x.whl', 'release-assets-a']]);
});

test('collectFiles: an artifact uploaded from several paths keeps them all', () => {
  const dir = tmp();
  const whl = put(dir, 'release-assets-x/dist/a.whl', 'wheel');
  const zip = put(dir, 'release-assets-x/plugin/b.zip', 'zip');
  assert.deepEqual(release.collectFiles(dir).map((f) => [f.name, f.path]), [['a.whl', whl], ['b.zip', zip]]);
});

test('collectFiles: a lone artifact downloaded flat, without its folder, is read', () => {
  const dir = tmp();
  const file = put(dir, 'dummy.txt', 'dummy');
  assert.deepEqual(release.collectFiles(dir).map((f) => [f.name, f.path, f.artifact]), [['dummy.txt', file, '']]);
});

test('collectFiles: one basename at two depths throws, naming both paths', () => {
  const dir = tmp();
  put(dir, 'release-assets-x/x.zip', '1');
  put(dir, 'release-assets-x/sub/x.zip', '2');
  assert.throws(() => release.collectFiles(dir), (err) => err.message.includes('release-assets-x/x.zip') && err.message.includes('release-assets-x/sub/x.zip'));
});

test('collectFiles: an empty dir has no files', () => {
  assert.deepEqual(release.collectFiles(tmp()), []);
});

test('collectFiles: a missing dir has no files', () => {
  assert.deepEqual(release.collectFiles(path.join(tmp(), 'nope')), []);
});

test('collectFiles: two artifacts with the same file name throw, naming both', () => {
  const dir = tmp();
  put(dir, 'a/x.zip', '1');
  put(dir, 'b/x.zip', '2');
  assert.throws(() => release.collectFiles(dir), (err) => err.message.includes('a/x.zip') && err.message.includes('b/x.zip'));
});

test('releaseFlags: a release is latest, a prerelease is not', () => {
  assert.deepEqual(release.releaseFlags('v1.2.3'), { prerelease: false, makeLatest: 'true' });
  assert.deepEqual(release.releaseFlags('v1.2.3-rc.1'), { prerelease: true, makeLatest: 'false' });
  assert.deepEqual(release.releaseFlags('v1.2-rc1'), { prerelease: true, makeLatest: 'false' });
});

test('composeBody: badges, a blank line, the notes, a blank line, the footer', () => {
  const body = release.composeBody({ ...CI, notes: 'The notes.\n', footer: 'The footer.' });
  assert.equal(body, [...BADGES, '', 'The notes.', '', 'The footer.'].join('\n') + '\n');
});

test('composeBody: an empty footer goes with its blank line', () => {
  const body = release.composeBody({ ...CI, notes: 'The notes.', footer: '' });
  assert.equal(body, [...BADGES, '', 'The notes.'].join('\n') + '\n');
});

test('composeBody: empty notes throw', () => {
  assert.throws(() => release.composeBody({ ...CI, notes: '  \n ', footer: 'f' }), /notes/);
});

test('composeBody: notes are taken verbatim', () => {
  const notes = '`x` $HOME ${{ github.token }}';
  assert.ok(release.composeBody({ ...CI, notes, footer: '' }).includes(notes));
});

test('summaryMarkdown: a dry run shows the tag, the whole body and a row per file', () => {
  const body = release.composeBody({ ...CI, notes: 'The notes.', footer: 'The footer.' });
  const files = [
    { name: 'x.whl', size: 5, sha256: 'a'.repeat(64) },
    { name: 'y.tar.gz', size: 13, sha256: 'b'.repeat(64) },
  ];
  const md = release.summaryMarkdown({ dryRun: true, tag: 'v1.2.3', prerelease: false, body, files });
  assert.match(md, /Dry run/);
  assert.ok(md.includes('v1.2.3'));
  assert.ok(md.includes(body));
  for (const f of files) assert.match(md, new RegExp(`^\\|.*${f.name}.*${f.sha256}.*\\|$`, 'm'));
});

test('summaryMarkdown: no files says so', () => {
  const md = release.summaryMarkdown({ dryRun: false, tag: 'v1.2.3', prerelease: false, body: 'b', files: [] });
  assert.match(md, /No files/);
  assert.doesNotMatch(md, /Dry run/);
});

function runEnv(over = {}) {
  const dir = tmp();
  const env = {
    TAG: 'v1.2.3-rc.1',
    DRY_RUN: 'true',
    BADGES: 'test.yml\n\nquality.yml\n',
    FOOTER: 'The footer.',
    ASSETS_DIR: path.join(dir, 'assets'),
    NOTES_FILE: put(dir, 'notes.md', 'The notes.'),
    OUT_DIR: path.join(dir, 'out'),
    GITHUB_SERVER_URL: CI.serverUrl,
    GITHUB_REPOSITORY: CI.repository,
    GITHUB_RUN_ID: CI.runId,
    GITHUB_WORKFLOW_REF: CI.workflowRef,
    ...over,
  };
  return { dir, env };
}

test('run: writes the body, sets every output and the summary', async () => {
  const { dir, env } = runEnv();
  const wheel = put(dir, 'assets/dist/x.whl', 'wheel');
  const core = fake.core();
  await release.run({ core, env });
  assert.deepEqual(core.failures, []);
  const body = fs.readFileSync(core.outputs.body_path, 'utf8');
  assert.equal(core.outputs.body_path, path.join(env.OUT_DIR, 'body.md'));
  assert.equal(body, [...BADGES, '', 'The notes.', '', 'The footer.'].join('\n') + '\n');
  assert.equal(core.outputs.files, wheel);
  assert.deepEqual(JSON.parse(core.outputs.files_json), [{ name: 'x.whl', size: 5, sha256: sha('wheel') }]);
  assert.equal(core.outputs.prerelease, 'true');
  assert.equal(core.outputs.make_latest, 'false');
  assert.match(core.summaryText(), /Dry run/);
  assert.ok(core.summaryText().includes(body));
});

test('run: missing notes fail the step, after the summary', async () => {
  const { dir, env } = runEnv({ DRY_RUN: 'false' });
  env.NOTES_FILE = path.join(dir, 'missing.md');
  const core = fake.core();
  await release.run({ core, env });
  assert.equal(core.failures.length, 1);
  assert.match(core.failures[0], /release-notes\.md/);
  assert.match(core.failures[0], /release-notes artifact/);
  assert.ok(core.summaryText().includes('v1.2.3-rc.1'));
  assert.equal(core.outputs.body_path, undefined);
});
