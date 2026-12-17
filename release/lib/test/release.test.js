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

const INSTALL = {
  serverUrl: 'https://github.com',
  repository: 'kubed-io/selenium-flow',
  pypi: 'kubed-selenium-flow',
  image: 'kubed/selenium-flow',
  mcpRegistry: 'io.kubed/selenium-flow',
  note: 'Set `GRID_URL` first: [Installing](https://github.com/kubed-io/selenium-flow/wiki/Installing)',
  files: [{ name: 'kubed_selenium_flow-1.2.3-py3-none-any.whl' }, { name: 'kubed_selenium_flow-1.2.3.tar.gz' }],
};
const sh = (cmd) => ['```sh', cmd, '```'];

test('installSection: a final release, every way to install, then the note', () => {
  const md = release.installSection({ ...INSTALL, tag: 'v1.2.3', prerelease: false });
  assert.equal(md, [
    '## Install',
    '',
    'PyPI · [kubed-selenium-flow](https://pypi.org/project/kubed-selenium-flow/1.2.3/)',
    ...sh('pip install kubed-selenium-flow==1.2.3'),
    '',
    'uvx',
    ...sh('uvx kubed-selenium-flow@1.2.3'),
    '',
    'Docker Hub · [kubed/selenium-flow:v1.2.3](https://hub.docker.com/r/kubed/selenium-flow)',
    ...sh('docker pull kubed/selenium-flow:v1.2.3'),
    '',
    'The wheel on this release',
    ...sh('pip install https://github.com/kubed-io/selenium-flow/releases/download/v1.2.3/kubed_selenium_flow-1.2.3-py3-none-any.whl'),
    '',
    'From the tag',
    ...sh('pip install git+https://github.com/kubed-io/selenium-flow.git@v1.2.3'),
    '',
    'MCP Registry · [io.kubed/selenium-flow](https://registry.modelcontextprotocol.io/v0.1/servers/io.kubed%2Fselenium-flow/versions/1.2.3)',
    '',
    INSTALL.note,
  ].join('\n'));
});

test('installSection: a prerelease leaves out PyPI, uvx and the registry, and keeps the rest', () => {
  const md = release.installSection({ ...INSTALL, tag: 'v1.2.3-rc.1', prerelease: true });
  for (const gone of ['PyPI', 'pypi.org', 'uvx', 'pip install kubed-selenium-flow==', 'MCP Registry', 'registry.modelcontextprotocol.io']) {
    assert.ok(!md.includes(gone), `${gone} is in a prerelease`);
  }
  assert.ok(md.includes('docker pull kubed/selenium-flow:v1.2.3-rc.1'));
  assert.ok(md.includes('releases/download/v1.2.3-rc.1/kubed_selenium_flow-1.2.3-py3-none-any.whl'));
  assert.ok(md.includes('pip install git+https://github.com/kubed-io/selenium-flow.git@v1.2.3-rc.1'));
  assert.ok(md.endsWith(`\n\n${INSTALL.note}`));
});

test('installSection: no pypi and no image is no section', () => {
  assert.equal(release.installSection({ ...INSTALL, tag: 'v1.2.3', prerelease: false, pypi: '', image: '' }), '');
});

test('installSection: no wheel among the files is no wheel line', () => {
  const md = release.installSection({ ...INSTALL, tag: 'v1.2.3', prerelease: false, files: [{ name: 'x.tar.gz' }] });
  assert.ok(!md.includes('releases/download'));
  assert.ok(!md.includes('The wheel'));
  assert.ok(md.includes('From the tag'));
});

test('installSection: the note and the names pass through byte for byte', () => {
  const note = '`x` $HOME ${{ github.token }} $(id)';
  const md = release.installSection({ ...INSTALL, tag: 'v1.2.3', prerelease: false, pypi: 'a$b', image: 'c`d', note });
  assert.ok(md.endsWith(`\n\n${note}`));
  assert.ok(md.includes('pip install a$b==1.2.3'));
  assert.ok(md.includes('docker pull c`d:v1.2.3'));
});

test('installSection: every wheel gets its own line, sorted by name', () => {
  const files = [{ name: 'b-1.2.3-py3-none-any.whl' }, { name: 'a-1.2.3-py3-none-any.whl' }];
  const md = release.installSection({ ...INSTALL, files, tag: 'v1.2.3', prerelease: false });
  const base = 'pip install https://github.com/kubed-io/selenium-flow/releases/download/v1.2.3/';
  assert.ok(md.includes(['The wheel on this release', ...sh(`${base}a-1.2.3-py3-none-any.whl\n${base}b-1.2.3-py3-none-any.whl`)].join('\n')));
});

test('installSection: a whitespace-only note adds nothing', () => {
  const md = release.installSection({ ...INSTALL, tag: 'v1.2.3', prerelease: false, note: '  \n ' });
  assert.ok(md.endsWith('versions/1.2.3)'));
});

test('composeBody: the install section goes after the notes and before the footer', () => {
  const body = release.composeBody({ ...CI, notes: 'The notes.', install: '## Install\n\nx', footer: 'The footer.' });
  assert.equal(body, [...BADGES, '', 'The notes.', '', '## Install', '', 'x', '', 'The footer.'].join('\n') + '\n');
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

test('run: the install inputs reach the body, between the notes and the footer', async () => {
  const { dir, env } = runEnv({ TAG: 'v1.2.3', PYPI: 'kubed-selenium-flow', IMAGE: 'kubed/selenium-flow', MCP_REGISTRY: 'io.kubed/selenium-flow', INSTALL_NOTE: 'The note.' });
  put(dir, 'assets/dist/kubed_selenium_flow-1.2.3-py3-none-any.whl', 'wheel');
  const core = fake.core();
  await release.run({ core, env });
  assert.deepEqual(core.failures, []);
  const body = fs.readFileSync(core.outputs.body_path, 'utf8');
  const install = release.installSection({
    serverUrl: CI.serverUrl, repository: CI.repository, tag: 'v1.2.3', prerelease: false,
    pypi: 'kubed-selenium-flow', image: 'kubed/selenium-flow', mcpRegistry: 'io.kubed/selenium-flow',
    note: 'The note.', files: [{ name: 'kubed_selenium_flow-1.2.3-py3-none-any.whl' }],
  });
  assert.equal(body, [...BADGES, '', 'The notes.', '', install, '', 'The footer.'].join('\n') + '\n');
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
