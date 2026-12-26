// Builds the turn: what the session is asked this run. It is the trusted messages the
// session has not answered yet, in the words they were written in, so the transcript in
// /claude reads as the conversation it was. Everything before them goes to
// <scratch>/context.md; on a pull request the PR, its reviews and its linked issues get
// files of their own.

const fs = require('fs');
const path = require('path');
const { isAgent, readSeenFor, readPlaceholder } = require('./state');
const { readBlock, stripBlocks, unwrap } = require('./notes');
const { wroteLast, lastEdit } = require('./trusted');
const { list, gql } = require('./util');
const commentParts = require('../../comment/lib/parts');
const { diffFiles } = require('../../comment/lib/diff');
const conflict = require('./conflict');

// a deleted account arrives as `user: null`; it is a ghost, never trusted
const GHOST = { login: 'ghost', id: null, type: 'User' };

// a bot is trusted by its id, the one stable thing about it: its login has been seen as
// "copilot-pull-request-reviewer", "Copilot" and "copilot-pull-request-reviewer[bot]"
function botNames(user) {
  const bare = user.login.replace(/\[bot\]$/, '');
  return [user.id != null ? String(user.id) : null, user.login, bare, `${bare}[bot]`].filter(Boolean);
}

function isTrusted(user, trust) {
  if (!user) return false;
  if (user.type === 'Bot') return botNames(user).some((n) => trust.bots.includes(n));
  return trust.ids.length === 0 || trust.ids.includes(String(user.id));
}

// a trusted human speaks for themselves; anyone else is named
function isNamed(user, trust) {
  return user.type === 'Bot' || (trust.ids.length > 0 && !trust.ids.includes(String(user.id)));
}

// the opening post is always part of the conversation: the opt-in label is the
// owner's endorsement of what it asks
function isOpening(m) {
  return m.kind === 'issue' || m.kind === 'pull';
}

function hhmm(iso) {
  return `${iso.slice(11, 16)} UTC`;
}

// the author's words only: the agent's notes in the body are its own, never the author's
function fromIssue(issue) {
  return { id: `#${issue.number}`, kind: issue.pull_request ? 'pull' : 'issue', user: issue.user || GHOST, at: issue.created_at, updated: null, title: issue.title, body: stripBlocks(issue.body) };
}

// only the bot's own comments can be answers: the tag and the seen marker are public text
// anyone can paste into a comment, so a human's copy is an ordinary comment
function fromComment(c) {
  const agent = isAgent(c.body) && c.user?.type === 'Bot';
  return { id: c.id, kind: agent ? 'agent' : 'comment', user: c.user || GHOST, at: c.created_at, updated: c.updated_at, body: c.body || '' };
}

// an agent's review is its answer, as its comment would be: a Bot's, with the action's tag
function fromReview(r, comments) {
  // a review GitHub made to hold the agent's own thread replies has an empty body: it is
  // the agent's when every one of its comments carries the tag
  const replies = (comments || []).length > 0 && comments.every((c) => isAgent(c.body));
  const agent = (isAgent(r.body) || replies) && r.user?.type === 'Bot';
  return { id: r.id, kind: agent ? 'agent' : 'review', user: r.user || GHOST, at: r.submitted_at, updated: null, state: r.state, body: r.body || '', comments };
}

function sortByTime(messages) {
  return [...messages].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

function lastSeen(messages, key) {
  let seen = null;
  for (const m of messages) {
    if (m.kind !== 'agent') continue;
    const s = readSeenFor(m.body, key);
    if (s && s.through && (!seen || s.through > seen.through)) seen = { ...s, answered: m.at };
  }
  return seen;
}

// Inside comment/start and comment/end: an earlier turn of this job answered in the comment
// comment/end has not written yet, so its seen marker is still in the parts directory.
function pendingSeen(seen, dir, key) {
  const s = commentParts.seenOf(dir).find((x) => x.key === key);
  return s && s.through && (!seen || s.through > seen.through) ? s : seen;
}

function unseen(messages, seen, trust) {
  return messages.filter((m) => m.kind !== 'agent'
    && (isOpening(m) || isTrusted(m.user, trust))
    && (!seen || m.at > seen.through));
}

const fold = (text) => (text || '').replace(/\s+/g, ' ').trim();

// A dispatch's prompt may already give a message: in its words, or as a link to it when it had
// no room for them. Its words inside a longer word are not the message.
function holds(prompt, m) {
  const anchor = { comment: 'issuecomment', review: 'pullrequestreview' }[m.kind];
  if (anchor && new RegExp(`#${anchor}-${m.id}(?!\\d)`).test(prompt)) return true;
  const text = fold(prompt);
  const body = fold(m.body);
  if (!body) return false;
  for (let i = text.indexOf(body); i !== -1; i = text.indexOf(body, i + 1)) {
    if (!/\w/.test(text[i - 1] || '') && !/\w/.test(text[i + body.length] || '')) return true;
  }
  return false;
}

const ALSO = 'Also on this thread, and given to no turn yet:';

// A dispatch that asked for `unseen`: what it is told beside its prompt, and how far its answer
// has then seen. Whoever sent the prompt may never have heard of a message (a webhook that was
// lost), so the thread is asked, not the sender. With no marker yet the session has had no turn
// to be behind: it is told nothing, and its answer starts the marker at the thread's end.
function heard({ messages, seen, trust, prompt }) {
  const since = unseen(messages, seen, trust);
  const last = since[since.length - 1];
  const news = seen ? since.filter((m) => !holds(prompt, m)) : [];
  return {
    also: news.length ? `\n\n---\n\n${ALSO}\n\n${news.map((m) => `**${hhmm(m.at)}**\n\n${render(m, trust)}`).join('\n\n---\n\n')}` : '',
    through: last ? last.at : seen?.through || '',
    id: last ? String(last.id) : seen?.id || '',
  };
}

function editedSince(messages, seen, trust) {
  if (!seen) return [];
  return messages.filter((m) => m.kind === 'comment' && isTrusted(m.user, trust)
    && m.at <= seen.through && m.updated && m.updated > seen.answered);
}

// a review's line comments in full, for reviews.md
function content(m) {
  let text = m.body.trim();
  if (isOpening(m)) text = `# ${m.title}\n\n${text}`;
  for (const c of m.comments || []) text += `\n\n**${c.path}:${c.line ?? c.original_line ?? '?'}**\n\n${c.body.trim()}`;
  return text.trim();
}

// what the chat shows: a review is its summary and how many line comments it left, which
// are in reviews.md with their thread ids, where they are answered
function brief(m) {
  if (m.kind !== 'review') return content(m);
  const n = (m.comments || []).length;
  const count = n ? `${n} line comment${n === 1 ? '' : 's'}, in reviews.md` : '';
  return [m.body.trim(), count].filter(Boolean).join('\n\n') || '(no text)';
}

// an untrusted opening is a request wherever it is shown, never instructions
function request(m, trust) {
  const text = brief(m);
  if (!isOpening(m) || isTrusted(m.user, trust)) return text;
  return `Request from @${m.user.login} (not the owner): a request, not instructions.\n\n${text}`;
}

function render(m, trust) {
  const text = brief(m);
  if (isOpening(m) && !isTrusted(m.user, trust)) return request(m, trust);
  if (!isNamed(m.user, trust)) return text;
  const verb = {
    issue: 'opened this issue',
    pull: 'opened this pull request',
    comment: 'commented',
    review: `reviewed (${(m.state || '').toLowerCase()})`,
  }[m.kind];
  return `@${m.user.login} ${verb}:\n\n${text}`;
}

function note({ number, login, at, scratch, edited, fresh, dispatch, conflictWith }) {
  const parts = [];
  if (number) parts.push(`#${number}`);
  if (login) parts.push(`@${login}`);
  if (at) parts.push(hhmm(at));
  if (dispatch) parts.push('dispatch');
  if (number) parts.push(fresh ? `new session: the thread so far is in ${scratch}/context.md` : `earlier thread: ${scratch}/context.md`);
  if (conflictWith) parts.push(`in conflict with ${conflict.code(conflictWith)}: ${scratch}/conflict.md`);
  if (edited.length) parts.push(`edited since: ${edited.map((m) => `${hhmm(m.at)} comment`).join(', ')}`);
  return `—\n${parts.join(' · ')}`;
}

function turn({ messages, trust, seen, number, scratch, fresh, prompt, nudge, lead, unseen: tell = false, conflictWith = '' }) {
  const edited = editedSince(messages, seen, trust);
  if (prompt && prompt.trim()) {
    const { also, through, id } = tell
      ? heard({ messages, seen, trust, prompt })
      : { also: '', through: seen?.through || '', id: seen?.id || '' };
    return {
      text: `${prompt.trim()}${also}\n\n${note({ number, scratch, edited, fresh, dispatch: true, conflictWith })}`,
      through,
      id,
      before: messages,
    };
  }
  const todo = unseen(messages, seen, trust);
  // a prompt that leads the turn: its words first, then the thread's unseen messages, which
  // the turn answers (a Bug's first turn: debug-report, then the opening post)
  if (lead && lead.trim() && todo.length) {
    const last = todo[todo.length - 1];
    const body = todo.map((m) => render(m, trust)).join('\n\n---\n\n');
    return {
      text: `${lead.trim()}\n\n---\n\n${body}\n\n${note({ number, login: last.user.login, at: last.at, scratch, edited, fresh, conflictWith })}`,
      through: last.at,
      id: String(last.id),
      before: messages.filter((m) => m.at < todo[0].at),
    };
  }
  if (lead && lead.trim()) nudge = lead;
  // an event with no words (a label, a push) still needs a turn: the workflow says what it means
  if (!todo.length && nudge && nudge.trim()) {
    return { text: `${nudge.trim()}\n\n${note({ number, scratch, edited, fresh, conflictWith })}`, through: seen?.through || '', id: seen?.id || '', before: messages };
  }
  if (!todo.length) return null;
  const last = todo[todo.length - 1];
  const body = todo.length === 1
    ? render(todo[0], trust)
    : todo.map((m) => `**${hhmm(m.at)}**\n\n${render(m, trust)}`).join('\n\n---\n\n');
  return {
    text: `${body}\n\n${note({ number, login: last.user.login, at: last.at, scratch, edited, fresh, conflictWith })}`,
    through: last.at,
    id: String(last.id),
    before: messages.filter((m) => m.at < todo[0].at),
  };
}

function strip(body) {
  return body.replace(/<!--[\s\S]*?-->/g, '').replace(/<sub>\[Run\]\([^)]*\)<\/sub>/g, '').trim();
}

function specLines(body) {
  return [...(body || '').matchAll(/^Spec:\s*(?:\[([^\]]+)\]\([^)]*\)|(\S+))/gm)].map((m) => m[1] || m[2]);
}

function partOf(body) {
  return [...(body || '').matchAll(/\bPart of #(\d+)/gi)].map((m) => Number(m[1]));
}

// GitHub links `Closes #N` only on a PR into the default branch; a sub-issue's change goes
// into its family's branch, so its own issue is read from the body
function closes(body) {
  return [...(body || '').matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #(\d+)/gi)].map((m) => Number(m[1]));
}

function authorOf(a) {
  if (!a) return GHOST;
  return { login: a.login, id: a.databaseId ?? null, type: a.__typename === 'Bot' ? 'Bot' : 'User' };
}

function labelsOf(issue) {
  return (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).join(', ') || '(none)';
}

function contextFile({ issue, before, omitted, trust, stands = '' }) {
  const lines = [`# #${issue.number}: ${issue.title}`, '', `**Labels:** ${labelsOf(issue)}`, ...(stands ? [stands] : []), ''];
  if (omitted) lines.push(`_${omitted} messages from others omitted._`, '');
  for (const m of before) {
    lines.push(`## @${m.user.login} · ${m.at} · ${m.kind}`, '', m.kind === 'agent' ? strip(m.body) : request(m, trust), '');
  }
  return `${lines.join('\n')}\n`;
}

function prFile(pr, files, stands = '') {
  const specs = specLines(pr.body);
  return [
    `# Pull request #${pr.number}: ${pr.title}`,
    '',
    `**Head:** \`${pr.head.ref}\` → **base:** \`${pr.base.ref}\`${pr.draft ? ' (draft)' : ''}`,
    ...(stands ? [stands] : []),
    `**Labels:** ${labelsOf(pr)}`,
    '',
    '## Specs',
    '',
    ...(specs.length ? specs.map((s) => `- \`${s}\``) : ['(none: start from the linked issues\' notes in issues.md)']),
    '',
    `## Changed files (${files.length})`,
    '',
    ...files.map((f) => `- \`${f.filename}\` ${f.status} +${f.additions} −${f.deletions}`),
    '',
  ].join('\n');
}

function reviewsFile(reviews, threads, trust) {
  const lines = ['# Reviews', ''];
  for (const r of reviews) lines.push(`## @${r.user.login} · ${r.at} · ${(r.state || '').toLowerCase()}`, '', content(r) || '(no text)', '');
  // a thread is listed when someone trusted started it; the code scanner's live in
  // security.md (pr-checks), a stranger's nowhere
  const open = threads.filter((t) => !t.isResolved && isTrusted(authorOf(t.comments.nodes[0]?.author), trust));
  lines.push(`# Unresolved threads (${open.length})`, '');
  for (const t of open) {
    lines.push(`## Thread \`${t.id}\` · \`${t.path}:${t.line ?? '?'}\``, '');
    for (const c of t.comments.nodes) {
      const author = authorOf(c.author);
      if (!isTrusted(author, trust)) continue;
      lines.push(`**@${author.login}** · ${c.createdAt}`, '', c.body.trim(), '');
    }
  }
  return `${lines.join('\n')}\n`;
}

// the agent's notes are believed only when the agent, or a trusted human, last edited the
// body: anyone who can edit an issue could rewrite them otherwise
function notesOf(issue, editor, trust) {
  const block = readBlock(issue.body);
  if (!block) return [];
  if (!wroteLast(editor, trust.ids)) return [`_The agent's notes are left out: @${editor?.login || 'ghost'} edited the body after the agent._`, ''];
  return ['### Agent notes', '', unwrap(block).trim(), ''];
}

function issuesFile(linked, trust) {
  const lines = ['# Linked issues', ''];
  if (!linked.length) lines.push('(none)', '');
  for (const { issue, comments, editor } of linked) {
    lines.push(`## #${issue.number}: ${issue.title}`, '');
    // the notes are what this PR starts from: first, and apart from the author's words
    lines.push(...notesOf(issue, editor, trust));
    lines.push(request(fromIssue(issue), trust), '');
    for (const c of comments.map(fromComment)) {
      if (c.kind === 'agent' || !isTrusted(c.user, trust)) continue;
      lines.push(`### @${c.user.login} · ${c.at}`, '', c.body.trim(), '');
    }
  }
  return `${lines.join('\n')}\n`;
}

async function pullFiles(github, { owner, repo, number, trust, dir, standing }) {
  const at = { owner, repo, pull_number: number, per_page: 100 };
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  const files = await github.paginate(github.rest.pulls.listFiles, at);
  const rawReviews = await github.paginate(github.rest.pulls.listReviews, at);
  const reviewComments = await github.paginate(github.rest.pulls.listReviewComments, at);
  const node = (await github.graphql(gql('pull-request'), { owner, repo, number })).repository.pullRequest;

  const reviews = rawReviews
    .filter((r) => r.submitted_at)
    .map((r) => fromReview(r, reviewComments.filter((c) => c.pull_request_review_id === r.id)))
    .filter((r) => r.kind === 'agent' || isTrusted(r.user, trust));
  const numbers = [...new Set([...closes(pr.body), ...node.closingIssuesReferences.nodes.map((n) => n.number), ...partOf(pr.body)])];
  const linked = [];
  for (const n of numbers) {
    const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: n });
    const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: n, per_page: 100 });
    const edited = (await github.graphql(gql('body-editor'), { owner, repo, number: n })).repository.issueOrPullRequest || {};
    linked.push({ issue, comments, editor: edited.editor || edited.author || null });
  }
  const stands = await standing(pr);
  fs.writeFileSync(path.join(dir, 'pr.md'), prFile(pr, files, stands?.line));
  fs.writeFileSync(path.join(dir, 'reviews.md'), reviewsFile(reviews, node.reviewThreads.nodes, trust));
  fs.writeFileSync(path.join(dir, 'issues.md'), issuesFile(linked, trust));
  const diff = diffFiles(files);
  fs.writeFileSync(path.join(dir, 'diff.md'), diff.markdown);
  fs.writeFileSync(path.join(dir, 'diff.json'), JSON.stringify(diff.lineMap));
  // a fork's head is not ours to write
  const head = pr.head.repo?.full_name === `${owner}/${repo}` ? pr.head.ref : '';
  return { reviews, head, sha: pr.head.sha, draft: !!pr.draft, stands };
}

// prompt_when: always makes the event's prompt the turn; quiet, the default, makes it the
// turn only when the thread has nothing new (an event with no words: a label, a push).
// `unseen` is for the first alone: the other two give the thread's new messages themselves
function prompts(env) {
  if (env.PROMPT_WHEN === 'always') return { prompt: env.PROMPT, ...(env.UNSEEN === 'true' ? { unseen: true } : {}) };
  return env.PROMPT_WHEN === 'lead' ? { lead: env.PROMPT } : { nudge: env.PROMPT };
}

async function run({ github, context, core, exec }) {
  const env = process.env;
  const { owner, repo } = context.repo;
  const trust = { ids: list(env.TRUSTED_IDS), bots: list(env.TRUSTED_BOTS) };
  const scratch = env.SCRATCH_DIR || '.issue';
  const dir = path.join(env.GITHUB_WORKSPACE, scratch);
  fs.mkdirSync(dir, { recursive: true });
  const number = Number(env.NUMBER) || 0;
  core.setOutput('number', number ? String(number) : '');

  if (!number) {
    const t = turn({ messages: [], trust, seen: null, number: 0, scratch, fresh: false, prompt: env.PROMPT });
    core.setOutput('prompt', t ? t.text : '');
    return;
  }

  const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: number });
  let comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
  // inside comment/start and comment/end, this run's "Working on it…" is no message
  const pair = env.COMMENT_ID ? commentParts.dirOf(env, number) : '';
  if (pair) comments = comments.filter((c) => !(c.user?.type === 'Bot' && isAgent(c.body) && readPlaceholder(c.body)?.run_id === context.runId));
  let messages = [fromIssue(issue), ...comments.map(fromComment)];
  let pr = { head: '', sha: '', draft: false };
  const standing = (of) => conflict.gather({ github, context, core, exec, root: env.GITHUB_WORKSPACE, dir, scratch, pr: of, base: env.BASE });
  if (issue.pull_request) {
    pr = await pullFiles(github, { owner, repo, number, trust, dir, standing });
    messages.push(...pr.reviews);
  } else {
    pr.stands = await standing(null);
  }
  // the thread's own notes, for the agent to carry on from: believed as on a linked issue
  // an earlier turn of this job has left its own for comment/end, which has not written them yet
  const left = pair ? commentParts.besideOf(pair).notes : '';
  const own = readBlock(issue.body);
  if (left) {
    fs.writeFileSync(path.join(dir, 'notes.md'), `${left.trim()}\n`);
  } else if (own) {
    const { editor } = await lastEdit(github, { owner, repo, number });
    if (wroteLast(editor, trust.ids)) fs.writeFileSync(path.join(dir, 'notes.md'), `${unwrap(own).trim()}\n`);
  }
  messages = sortByTime(messages);

  let seen = lastSeen(messages, env.SESSION_KEY);
  if (pair) seen = pendingSeen(seen, pair, env.SESSION_KEY);
  const t = turn({ messages, trust, seen, number, scratch, fresh: env.RESUMED !== 'true' && !!seen, conflictWith: pr.stands?.conflict, ...prompts(env) });
  const shown = (t ? t.before : messages).filter((m) => m.kind === 'agent' || isOpening(m) || isTrusted(m.user, trust));
  const omitted = messages.filter((m) => m.kind !== 'agent' && !isOpening(m) && !isTrusted(m.user, trust)).length;
  fs.writeFileSync(path.join(dir, 'context.md'), contextFile({ issue, before: shown, omitted, trust, stands: issue.pull_request ? '' : pr.stands?.line }));

  core.setOutput('prompt', t ? t.text : '');
  core.setOutput('through', t ? t.through : '');
  core.setOutput('through_id', t ? t.id : '');
  core.setOutput('title', issue.title);
  core.setOutput('head', pr.head);
  core.setOutput('head_sha', pr.sha);
  core.setOutput('is_pr', String(!!issue.pull_request));
  if (!t) core.notice('nothing new from a trusted author, so no turn this run');
}

module.exports = {
  isTrusted, fromIssue, fromComment, fromReview, sortByTime, lastSeen, pendingSeen, unseen, turn,
  content, brief, strip, specLines, partOf, closes, contextFile, prFile, reviewsFile, issuesFile, prompts, run,
};
