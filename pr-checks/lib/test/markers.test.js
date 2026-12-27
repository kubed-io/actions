const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const markers = require('../markers');

// a submodule by path needs protocol.file, which git refuses by default since CVE-2022-39253
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, env: ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const exec = {
  getExecOutput: async (cmd, args, { cwd, ignoreReturnCode }) => {
    const r = spawnSync(cmd, args, { cwd, env: ENV, encoding: 'utf8' });
    if (r.status && !ignoreReturnCode) throw new Error(r.stderr);
    return { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
  },
};

const CONFLICT = ['a', '<<<<<<< wiki/issue-1', 'ours', '=======', 'theirs', '>>>>>>> wiki/main', 'b', ''].join('\n');

// a repository with `files`, and a submodule `docs` holding `wiki`, cloned as a runner checks it
// out: the submodule's folder is there and empty
function checkout(t, files, wiki) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'markers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = (name, tree) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    for (const [file, text] of Object.entries(tree)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
    return dir;
  };
  const repo = make('repo', files);
  if (wiki) {
    git(repo, 'submodule', 'add', '-q', make('wiki', wiki), 'docs');
    git(repo, 'commit', '-q', '-m', 'docs');
  }
  git(root, 'clone', '-q', repo, 'work');
  return path.join(root, 'work');
}

async function check(cwd) {
  const said = { errors: [], failed: '' };
  await markers.run({ cwd, exec, core: { error: (m, at) => said.errors.push(`${at.file}:${at.startLine}`), setFailed: (m) => { said.failed = m; }, info() {} } });
  return said;
}

test('a conflict in the pinned wiki fails, with the file and the line it opens on', async (t) => {
  const said = await check(checkout(t, { 'a.md': 'fine\n' }, { 'plans/my page.md': CONFLICT + CONFLICT, 'Home.md': 'fine\n' }));
  assert.deepEqual(said.errors, ['docs/plans/my page.md:2', 'docs/plans/my page.md:9']);
  assert.equal(said.failed, '2 unsettled merge conflicts');
});

test("a conflict in the repository's own file fails, with no submodule there", async (t) => {
  const said = await check(checkout(t, { 'src/a.py': CONFLICT }));
  assert.deepEqual(said.errors, ['src/a.py:2']);
  assert.equal(said.failed, '1 unsettled merge conflict');
});

test('a clean tree passes, and so does a page that shows a marker or a heading underlined with =', async (t) => {
  const said = await check(checkout(t, { 'a.md': 'Title\n=======\n' }, { 'git.md': 'It opens with\n<<<<<<< HEAD\nand so on.\n    >>>>>>> main\n' }));
  assert.deepEqual(said, { errors: [], failed: '' });
});

test('a pin that cannot be fetched is an error, not a clean tree', async (t) => {
  const work = checkout(t, {}, { 'Home.md': 'x\n' });
  fs.rmSync(path.join(work, '..', 'wiki'), { recursive: true });
  await assert.rejects(check(work));
});
