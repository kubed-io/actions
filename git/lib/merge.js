// Merges read, not made: what `git merge` left unmerged, and what `git merge-tree` says of one
// without a checkout. pr-update merges by it; issue-agent tells the agent of a conflict by it.

async function git(exec, root, args, { env, ok = false } = {}) {
  const r = await exec.getExecOutput('git', ['-C', root, ...args], { silent: true, ignoreReturnCode: true, env });
  if (r.exitCode && !ok) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout || '').trim() || `exit ${r.exitCode}`}`);
  return { code: r.exitCode, out: r.stdout || '', err: r.stderr || '' };
}

// `git ls-files -u -z`: each conflicted path and its stages (1 the merge base, 2 ours, 3 theirs)
function unmerged(out) {
  const paths = new Map();
  for (const rec of out.split('\0').filter(Boolean)) {
    const m = /^(\d+) ([0-9a-f]+) (\d)\t([\s\S]*)$/.exec(rec);
    if (!m) continue;
    const [, mode, sha, stage, p] = m;
    if (!paths.has(p)) paths.set(p, {});
    paths.get(p)[stage] = { mode, sha };
  }
  return [...paths].map(([p, stages]) => ({ path: p, stages }));
}

const isLink = (s) => s[2]?.mode === '160000' && s[3]?.mode === '160000';

// `git merge-tree --write-tree -z`: the tree, the conflicted files (names with `--name-only`,
// else the records `unmerged` reads), and whether every conflict is a passage both changed
// (`CONFLICT (contents)`), which leaves markers in the file; one deleted on a side, a binary, a
// rename does not
function mergeTreeOf(out) {
  const recs = out.split('\0');
  const tree = (recs[0] || '').trim();
  let i = 1;
  const files = [];
  while (i < recs.length && recs[i] !== '') files.push(recs[i++]);
  let text = true;
  for (i += 1; i < recs.length;) {
    const count = Number(recs[i]);
    if (!Number.isInteger(count) || recs[i] === '') break;
    const type = recs[i + 1 + count];
    if (type !== 'Auto-merging' && type !== 'CONFLICT (contents)') text = false;
    i += count + 3;
  }
  return { tree, files, text };
}

module.exports = { git, unmerged, isLink, mergeTreeOf };
