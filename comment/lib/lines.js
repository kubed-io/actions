// Line comments: an answer on a PR that points at lines of its diff goes as one review, the
// answer its body and the comments under it, the way Copilot reviews. That is GitHub's review
// API, not a comment's; comment/end picks between them, so a step only says what to post.
//
// A step hands its comments over split already: `inline` on the diff it read, `outside` off
// it; comment/end splits the ones in its `review` input itself (diff.js). Outside ones are
// listed in the body. GitHub refuses a whole review for one comment it will not place, so a
// refused review goes once more with every comment in its body; refused again, there is no
// review and the answer is a plain comment.

const { usable, split, diffAt } = require('./diff');

// a fence longer than any backtick run in the text, so a suggestion can hold code fences
function fence(text) {
  const longest = Math.max(0, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function commentBody(c) {
  if (typeof c.suggestion !== 'string') return c.body.trim();
  const f = fence(c.suggestion);
  return `${c.body.trim()}\n\n${f}suggestion\n${c.suggestion.replace(/\n$/, '')}\n${f}`;
}

function toGithub(c) {
  const out = { path: c.path, line: c.line, side: 'RIGHT', body: commentBody(c) };
  if (c.start_line && c.start_line !== c.line) Object.assign(out, { start_line: c.start_line, start_side: 'RIGHT' });
  return out;
}

// comments that are not under the review, as a list in its body
function listed(comments, title = 'Outside the diff') {
  if (!comments.length) return '';
  const items = comments.map((c) => {
    const where = c.start_line && c.start_line !== c.line ? `${c.path}:${c.start_line}-${c.line}` : `${c.path}:${c.line}`;
    return `- **\`${where}\`**: ${commentBody(c).replace(/\n/g, '\n  ')}`;
  });
  return `**${title}**\n\n${items.join('\n')}`;
}

// comment/end's `review` input: an agent wrote it, so what is wrong with it is a warning and
// the answer still goes out. The warning never quotes it: its text could be a workflow command.
function fromInput(text, core) {
  if (!(text || '').trim()) return [];
  let review;
  try {
    review = JSON.parse(text);
  } catch {
    core.warning('`review` is not JSON: the answer goes without its line comments');
    return [];
  }
  if (review === null) return [];
  const all = review.comments ?? (typeof review === 'object' && !Array.isArray(review) ? [] : null);
  if (!Array.isArray(all)) {
    core.warning('`review` is not {"comments": [...]}: the answer goes without its line comments');
    return [];
  }
  const good = usable(all);
  if (good.length < all.length) core.warning(`${all.length - good.length} of the ${all.length} comments in \`review\` have no path, line or body, and are left out`);
  return good;
}

// the input's comments, split as a step would; `unread` when there was no diff to split them by
async function place({ github, context, core, number, comments, sha }) {
  const at = await diffAt({ github, core, ...context.repo, number, sha });
  return { commit_id: at.sha, ...split(comments, at.lineMap), unread: !at.lineMap };
}

// One review is on one commit. Comments made on another are listed by its name, never moved:
// their lines hold other text here, and a suggestion would overwrite it. The input's commit
// has the review, unless only the steps' has comments to put under one.
function join(left, placed) {
  if (!left) return placed;
  if (left.commit_id === placed.commit_id) {
    return { ...placed, inline: [...left.inline, ...placed.inline], outside: [...left.outside, ...placed.outside] };
  }
  const [on, off] = placed.inline.length || !left.inline.length ? [placed, left] : [left, placed];
  return { ...on, elsewhere: { commit_id: off.commit_id, comments: [...off.inline, ...off.outside] } };
}

// what the body lists: the comments not under the review, or with no review `everything`
function inBody({ inline, outside, unread, elsewhere }, everything = false) {
  const title = unread || (everything && inline.length) ? 'Line comments' : 'Outside the diff';
  const own = listed(everything ? [...inline, ...outside] : outside, title);
  if (!elsewhere) return own;
  const on = elsewhere.commit_id ? ` on ${elsewhere.commit_id.slice(0, 7)}` : '';
  return [own, listed(elsewhere.comments, `Line comments${on}`)].filter(Boolean).join('\n\n');
}

// one COMMENT review on the commit the comments were made on; null when GitHub refuses twice
async function postReview({ github, context, core, number, lines, bodyWith }) {
  const at = { ...context.repo, pull_number: number, commit_id: lines.commit_id, event: 'COMMENT' };
  try {
    return (await github.rest.pulls.createReview({ ...at, body: bodyWith(inBody(lines)), comments: lines.inline.map(toGithub) })).data;
  } catch (e) {
    core.warning(`GitHub refused the review (${e.message}); posting it again with every comment in its body`);
  }
  try {
    return (await github.rest.pulls.createReview({ ...at, body: bodyWith(inBody(lines, true)), comments: [] })).data;
  } catch (e) {
    core.warning(`GitHub refused that too (${e.message}); the answer goes as a comment`);
    return null;
  }
}

module.exports = { fence, commentBody, toGithub, listed, fromInput, place, join, inBody, postReview };
