// The checks report: what failed on a head, written for the code agent and uploaded as an
// artifact. Run as a checks workflow's last job, after every check.
//
// It reads the whole head, every check run on it and not only this run's, so its answer is the
// failure summary the agent flow's n8n tool gives: both are built on failed-checks.js, the
// shared core, a copy held equal to its source by test/failed-checks.test.js. report.json is
// that answer; report.md is it written out. This job, still running, is counted as pending.

const fs = require('fs');
const path = require('path');

const CORE = fs.readFileSync(path.join(__dirname, 'failed-checks.js'), 'utf8');
const { pickFailures, summarise, FAILING } = new Function(`${CORE}\nreturn { pickFailures, summarise, FAILING };`)();

// a commit id as GitHub writes it: SHA-1, or SHA-256 in a repository that uses it
const SHA_OK = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
// the summary has room for this much
const SUMMARY = 900000;

// a refusal as the core takes one: GitHub's message, else the status, else the error's own
function refusal(err) {
  const said = err?.response?.data?.message;
  return { error: { description: typeof said === 'string' && said ? said : err?.status ? `status ${err.status}` : err?.message || 'the request failed' } };
}

const answered = (request) => request.then(({ data }) => data, refusal);

// the job's log; octokit follows GitHub's redirect to storage
async function logOf(github, repo, id) {
  const got = await answered(github.rest.actions.downloadJobLogsForWorkflowRun({ ...repo, job_id: id }));
  if (typeof got === 'string' || got?.error) return got;
  return got == null ? '' : Buffer.from(got).toString('utf8');
}

// what was asked: a pull request, a commit, or else the event's head
function askedOf(env, context) {
  const number = String(env.NUMBER ?? '').trim();
  const sha = String(env.SHA ?? '').trim();
  const byNumber = number !== '' && number !== '0';
  if (byNumber && sha) return { wrong: 'give number or sha, not both' };
  if (byNumber) return /^[1-9][0-9]*$/.test(number) ? { number: Number(number) } : { wrong: 'number is not a positive whole number' };
  if (sha) return SHA_OK.test(sha) ? { sha } : { wrong: 'sha is not a commit id in lower-case hex' };
  return { sha: context.payload?.pull_request?.head?.sha || context.sha };
}

const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const longestTicks = (text) => Math.max(0, ...(String(text).match(/`+/g) || []).map((t) => t.length));
// code that no backtick in it can close
function code(s) {
  const ticks = '`'.repeat(longestTicks(s) + 1);
  const pad = /^`|`$/.test(s) ? ' ' : '';
  return `${ticks}${pad}${s}${pad}${ticks}`;
}
function fence(lines) {
  const ticks = '`'.repeat(Math.max(3, longestTicks(lines.join('\n')) + 1));
  return [ticks, ...lines, ticks].join('\n');
}

function markdown(answer, failed) {
  const blocks = [
    `# Checks on ${answer.sha.slice(0, 7)}: ${failed ? `${failed} failed` : 'none failed'}`,
    `${answer.passed} passed, ${answer.pending} still running.`,
  ];
  for (const f of answer.failed) {
    blocks.push(`## ${f.name}: ${f.conclusion}`);
    if (f.url) blocks.push(f.url);
    if (f.title) blocks.push(oneLine(f.title));
    if (f.annotations.length) {
      const items = f.annotations.map((a) => {
        const line = `- ${a.level} ${code(`${a.path}:${a.line}`)}${a.title ? ` ${oneLine(a.title)}` : ''}: ${oneLine(a.message)}`;
        return a.details ? `${line}\n\n${fence(a.details.split(/\r?\n/))}` : line;
      });
      blocks.push('### Annotations', items.join(f.annotations.some((a) => a.details) ? '\n\n' : '\n'));
    }
    if (f.log.length) {
      blocks.push('### The log, up to its last error');
      if (f.step) blocks.push(`Step: ${code(f.step)}`);
      blocks.push(fence(f.log));
    }
    if (f.note) blocks.push(`${f.note[0].toUpperCase()}${f.note.slice(1)}.`);
  }
  if (answer.truncated.length) blocks.push('## Cut', answer.truncated.map((t) => `- ${t}`).join('\n'));
  return `${blocks.join('\n\n')}\n`;
}

async function run({ github, context, core, env = process.env }) {
  const asked = askedOf(env, context);
  if (asked.wrong) return core.setFailed(asked.wrong);
  const repo = context.repo;
  let sha = asked.sha;
  if (asked.number) ({ data: { head: { sha } } } = await github.rest.pulls.get({ ...repo, pull_number: asked.number }));

  const { data: body } = await github.rest.checks.listForRef({ ...repo, ref: sha, filter: 'latest', per_page: 100 });
  const picked = pickFailures(body, sha);
  const reads = await Promise.all(picked.picks.map((p) => Promise.all([
    answered(github.rest.checks.listAnnotations({ ...repo, check_run_id: p.id, per_page: 50 })),
    logOf(github, repo, p.id),
  ])));
  const answer = {
    repo: `${repo.owner}/${repo.repo}`,
    number: asked.number || 0,
    ...summarise(picked, reads.map(([a]) => a), reads.map(([, l]) => l)),
  };
  // every failed run read, the ones past the core's cap too
  const failed = (body?.check_runs || []).filter((r) => r?.status === 'completed' && FAILING.includes(r.conclusion)).length;

  const md = markdown(answer, failed);
  fs.mkdirSync(env.DIR, { recursive: true });
  fs.writeFileSync(path.join(env.DIR, 'report.md'), md);
  fs.writeFileSync(path.join(env.DIR, 'report.json'), `${JSON.stringify(answer, null, 2)}\n`);
  await core.summary.addRaw(md.slice(0, SUMMARY)).write();
  core.setOutput('failed', String(failed));
}

module.exports = { run };
