// Finds the conflict markers a merge left behind. pr-update commits a wiki merge with markers
// where both sides changed one passage, for the PR's agent to settle, and git calls that branch
// merged: without this check nothing says so, and quick-mcp's reached the published wiki
// (quick-mcp #279).

const OPEN = /^<{7} /;
const CLOSE = /^>{7} /;

// Each conflict of one file's marker lines, as the line it opens on. Only an opening with a
// closing after it is one, so a page that shows a single marker in its text is not.
function conflicts(lines) {
  const found = [];
  let opened = 0;
  for (const { line, text } of lines) {
    if (OPEN.test(text)) opened = opened || line;
    else if (CLOSE.test(text) && opened) {
      found.push(opened);
      opened = 0;
    }
  }
  return found;
}

// `git grep -z -n` writes each hit as path NUL line NUL text
function byFile(out) {
  const files = new Map();
  for (const hit of out.split('\n').filter(Boolean)) {
    const [path, line, text] = hit.split('\0');
    if (!files.has(path)) files.set(path, []);
    files.get(path).push({ line: Number(line), text });
  }
  return files;
}

async function run({ core, exec, cwd = process.cwd() }) {
  const git = (args, options) => exec.getExecOutput('git', args, { cwd, silent: true, ...options });
  await git(['submodule', 'update', '--init', '--depth', '1']);
  const got = await git(['grep', '-z', '-n', '-I', '--recurse-submodules', '-E', '^(<{7}|>{7}) '], { ignoreReturnCode: true });
  // 1 is no hit; anything above is git's own trouble, which must not pass for a clean tree
  if (got.exitCode > 1) throw new Error(`git grep failed: ${got.stderr.trim()}`);
  let count = 0;
  for (const [file, lines] of byFile(got.stdout)) {
    for (const startLine of conflicts(lines)) {
      count += 1;
      core.error(`${file}:${startLine} holds a merge conflict nobody settled: keep what both sides meant and take the markers out.`, { title: 'Conflict marker', file, startLine });
    }
  }
  if (count) core.setFailed(`${count} unsettled merge conflict${count === 1 ? '' : 's'}`);
  else core.info('no conflict markers');
}

module.exports = { run };
