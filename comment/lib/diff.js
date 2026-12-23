// The PR's diff and the lines of it a review comment may sit on. GitHub refuses a whole review
// for one comment it will not place, so comments are split on and off the diff before posting:
// by issue-agent for its own (issue-agent/lib/review.js), by comment/end for its `review` input.

const { compareFiles } = require('../../git/lib/util');

// The PR's diff with every new-side line numbered, so a review cites lines it read, and
// the lines a review comment may sit on (GitHub's RIGHT side, per file).
function diffFiles(files) {
  const lines = ['# Diff', '', 'New-side line numbers on the left: a review comment\'s `line` is one of these.', ''];
  const lineMap = {};
  for (const f of files) {
    lines.push(`## \`${f.filename}\` (${f.status})`, '');
    if (!f.patch) {
      lines.push('(no textual diff: binary, too large, or renamed only)', '');
      continue;
    }
    const allowed = [];
    let n = 0;
    lines.push('```diff');
    for (const l of f.patch.split('\n')) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
      if (hunk) {
        n = Number(hunk[1]);
        lines.push(l);
      } else if (l.startsWith('-')) {
        lines.push(`      ${l}`);
      } else if (l.startsWith('\\')) {
        lines.push(`      ${l}`);
      } else {
        allowed.push(n);
        lines.push(`${String(n).padStart(5)} ${l}`);
        n += 1;
      }
    }
    lines.push('```', '');
    lineMap[f.filename] = allowed;
  }
  return { markdown: `${lines.join('\n')}\n`, lineMap };
}

// a schema asks for these, but an agent's answer is not always what the schema asked
function usable(comments) {
  if (!Array.isArray(comments)) return [];
  return comments.filter((c) => c && typeof c.path === 'string' && c.path && Number.isInteger(c.line) && typeof c.body === 'string' && c.body.trim());
}

// every line of the range must be one the diff shows on its new side: one hunk, unbroken
function onDiff(c, lineMap) {
  const lines = lineMap?.[c.path];
  if (!lines) return false;
  const start = c.start_line ?? c.line;
  if (!(start <= c.line)) return false;
  const set = new Set(lines);
  for (let n = start; n <= c.line; n += 1) if (!set.has(n)) return false;
  return true;
}

function split(comments, lineMap) {
  const inline = [];
  const outside = [];
  for (const c of comments) (onDiff(c, lineMap) ? inline : outside).push(c);
  return { inline, outside };
}

// The PR's diff at a commit: its base...it, which needs `contents: read`. With no commit given,
// the PR's own files at its head, which need only the pull request's permission. No line map
// when it cannot be read, an issue's included.
async function diffAt({ github, core, owner, repo, number, sha }) {
  let at = sha;
  try {
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
    at = sha || pr.head.sha;
    const files = sha ? await compareFiles(github, owner, repo, `${pr.base.ref}...${sha}`)
      : await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: number, per_page: 100 });
    return { sha: at, lineMap: diffFiles(files).lineMap };
  } catch (e) {
    core.warning(`the diff at ${at || `#${number}'s head`} could not be read (${e.message}); every comment goes in the body`);
    return { sha: at, lineMap: null };
  }
}

module.exports = { diffFiles, usable, onDiff, split, diffAt };
