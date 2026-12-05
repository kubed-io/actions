// An issue's family: its top parent, or the issue itself. A family is one conversation, so
// its issues share a session and take their turns one at a time (spec 2026-11-03 Part 4).

const DEPTH = 8;

// the issue's parent, 0 for none. A parent in another repository is none: a family shares
// branches, so it lives in one repository, and a cross-repo parent is an upstream epic.
async function parentOf(github, { owner, repo }, number) {
  try {
    const { data } = await github.request('GET /repos/{owner}/{repo}/issues/{issue_number}/parent', { owner, repo, issue_number: number });
    const home = data?.repository_url;
    if (home && !home.toLowerCase().endsWith(`/repos/${owner}/${repo}`.toLowerCase())) return 0;
    return Number(data?.number) || 0;
  } catch (e) {
    if (e.status === 404) return 0;
    throw e;
  }
}

async function familyOf(github, repo, number) {
  let top = Number(number);
  const seen = new Set([top]);
  for (let i = 0; i < DEPTH; i += 1) {
    const up = await parentOf(github, repo, top);
    if (!up || seen.has(up)) break;
    seen.add(up);
    top = up;
  }
  return top;
}

module.exports = { parentOf, familyOf };
