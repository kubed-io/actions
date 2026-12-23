const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const report = require('../report');
const fake = require('../../../issue-agent/lib/test/fake');

// check runs, annotations and a job log GitHub really gave, on public kubed-io repositories
const FX = path.join(__dirname, 'fixtures');
const json = (name) => JSON.parse(fs.readFileSync(path.join(FX, name), 'utf8'));
const text = (name) => fs.readFileSync(path.join(FX, name), 'utf8');
// quick-mcp#219: one failed job of eleven runs, its step failing on a GitHub 500
const QUICK = json('quick-mcp-219.check-runs.json');
const QUICK_NOTES = json('quick-mcp-219.annotations.json');
const QUICK_LOG = text('quick-mcp-219.log');
const QUICK_SHA = 'b5086839103cee8dc3d2eecdfc6480f2b4b94ec0';
// hotline#95: a test report's check run, which is no job, with a test failure as a warning
const HOTLINE = json('hotline-95.check-runs.json');
const HOTLINE_NOTES = json('hotline-95.annotations.json');

const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const run = (id, name, conclusion, over = {}) => ({
  id, name, status: 'completed', conclusion, html_url: `https://github.com/o/r/actions/runs/9/job/${id}`,
  app: { slug: 'github-actions' }, output: { title: null }, ...over,
});
const runs = (...list) => ({ total_count: list.length, check_runs: list });
// a refusal as octokit throws it: GitHub's message in the body, the docs link in the message
const refused = (status, message) => Object.assign(new Error(`${message} - https://docs.github.com/rest`), { status, response: { status, data: { message } } });

function setup(routes, { env = {}, payload = {}, sha = 'cafe' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'checks-report-'));
  const github = fake.github({ 'checks.listAnnotations': [], 'actions.downloadJobLogsForWorkflowRun': '', ...routes });
  const core = fake.core();
  const context = fake.context({ runId: 77, job: 'checks', sha, payload });
  const go = () => report.run({ github, context, core, env: { DIR: dir, ...env } });
  const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
  const has = (f) => fs.existsSync(path.join(dir, f));
  const called = (name) => github.calls.filter((c) => c.name === name).map((c) => c.params);
  return { go, read, has, core, github, called };
}

test('the whole head is read, not the run: the latest check run of each check, one page', async () => {
  const t = setup({ 'checks.listForRef': runs(run(1, 'Test', 'success')) }, { env: { SHA } });
  await t.go();
  assert.deepEqual(t.called('checks.listForRef'), [{ owner: 'kubed-io', repo: 'selenium-flow', ref: SHA, filter: 'latest', per_page: 100 }]);
  assert.equal(t.called('actions.listJobsForWorkflowRun').length, 0);
});

test('nothing failed: says so, counts the rest, and this job still running is pending', async () => {
  const t = setup({ 'checks.listForRef': runs(
    run(1, 'Test', 'success'), run(2, 'Lint', 'skipped'), run(3, 'Checks', null, { status: 'in_progress' }),
  ) }, { env: { SHA } });
  await t.go();
  assert.equal(t.read('report.md'), '# Checks on abcdef1: none failed\n\n2 passed, 1 still running.\n');
  assert.deepEqual(JSON.parse(t.read('report.json')),
    { repo: 'kubed-io/selenium-flow', number: 0, sha: SHA, failed: [], passed: 2, pending: 1, truncated: [] });
  assert.equal(t.core.outputs.failed, '0');
  assert.match(t.core.summaryText(), /none failed/);
  assert.equal(t.called('checks.listAnnotations').length, 0);
});

test('a failed job: its annotations, the step that failed and its log up to the last error', async () => {
  const t = setup({
    'checks.listForRef': QUICK,
    'checks.listAnnotations': QUICK_NOTES,
    'actions.downloadJobLogsForWorkflowRun': QUICK_LOG,
  }, { env: { SHA: QUICK_SHA } });
  await t.go();
  assert.deepEqual(t.called('checks.listAnnotations'), [{ owner: 'kubed-io', repo: 'selenium-flow', check_run_id: 148988306113, per_page: 50 }]);
  assert.deepEqual(t.called('actions.downloadJobLogsForWorkflowRun'), [{ owner: 'kubed-io', repo: 'selenium-flow', job_id: 148988306113 }]);
  const answer = JSON.parse(t.read('report.json'));
  assert.deepEqual([answer.sha, answer.number, answer.passed, answer.pending, answer.truncated], [QUICK_SHA, 0, 10, 0, []]);
  assert.equal(answer.failed.length, 1);
  const f = answer.failed[0];
  assert.deepEqual([f.name, f.conclusion, f.app, f.note], ['Re-run PR Tasks', 'failure', 'github-actions', '']);
  assert.deepEqual(f.annotations, [{ path: '.github', line: 24, level: 'failure', title: '', message: 'Process completed with exit code 1.', details: '' }]);
  assert.match(f.step, /^Run run=\$\(gh api /);
  assert.deepEqual(f.log, [
    'failed to get jobs: HTTP 500 (https://api.github.com/repos/kubed-io/quick-mcp/actions/runs/48498990992/jobs?per_page=100)',
    'job 148988303018 cannot be rerun',
    '##[error]Process completed with exit code 1.',
  ]);
  const md = t.read('report.md');
  assert.match(md, /^# Checks on b508683: 1 failed\n\n10 passed, 0 still running\.\n\n## Re-run PR Tasks: failure\n\nhttps:\/\/github\.com\/kubed-io\/quick-mcp\/actions\/runs\/48498992228\/job\/148988306113\n/);
  assert.match(md, /### Annotations\n\n- failure `\.github:24`: Process completed with exit code 1\.\n/);
  assert.match(md, /### The log, up to its last error\n\nStep: `Run run=\$\(gh api [^\n]*`\n\n```\nfailed to get jobs: HTTP 500 [^\n]*\njob 148988303018 cannot be rerun\n##\[error\]Process completed with exit code 1\.\n```\n/);
  assert.doesNotMatch(md, /\x1b|^\d{4}-\d\d-\d\dT/m);
  assert.equal(t.core.outputs.failed, '1');
});

test('a check run that is no job: its warning and details shown, why there is no log said', async () => {
  const t = setup({
    'checks.listForRef': HOTLINE,
    'checks.listAnnotations': HOTLINE_NOTES,
    'actions.downloadJobLogsForWorkflowRun': () => refused(404, 'Not Found'),
  }, { env: { SHA: 'e33e1d0702a7b5809ac255e994bcc16ad52059f5ef4d05a69b78608fd361c952' } });
  await t.go();
  const answer = JSON.parse(t.read('report.json'));
  assert.deepEqual(answer.failed.map((f) => [f.name, f.note]), [['Unit test results', 'no log: Not Found']]);
  assert.equal(answer.passed, 16);
  assert.deepEqual(answer.truncated, ['Unit test results: annotation details cut at 600 characters']);
  const md = t.read('report.md');
  assert.match(md, /^# Checks on e33e1d0: 1 failed\n/);
  // the title GitHub gave the run, and the test failure under its annotation
  assert.match(md, /## Unit test results: failure\n\n\S+\n\n1 fail, 22 skipped/u);
  assert.match(md, /- warning `tests\.test_hub_turns:0` 1 out of 2 runs failed: test_progress_sets_status_message_while_working\[redis\] \(tests\.test_hub_turns\): results\/test-results-3\.11\/test-results\.xml \[took 0s\]\n\n```\nAssertionError: assert \[\] == \['so far \*\*\*'\]/);
  assert.match(md, /\nNo log: Not Found\.\n/);
  assert.match(md, /\n## Cut\n\n- Unit test results: annotation details cut at 600 characters\n$/);
});

test('annotations that cannot be read are said too, and the report still writes', async () => {
  const t = setup({
    'checks.listForRef': runs(run(1, 'Bench', 'timed_out')),
    'checks.listAnnotations': () => refused(403, 'Resource not accessible by integration'),
    'actions.downloadJobLogsForWorkflowRun': () => Object.assign(new Error('socket hang up')),
  }, { env: { SHA } });
  await t.go();
  assert.equal(JSON.parse(t.read('report.json')).failed[0].note, 'no annotations: Resource not accessible by integration; no log: socket hang up');
  assert.match(t.read('report.md'), /## Bench: timed_out[\s\S]*No annotations: Resource not accessible by integration; no log: socket hang up\.\n/);
});

test('failed counts every failed run read; the report holds the first ten and says so', async () => {
  const many = Array.from({ length: 13 }, (_, i) => run(i + 1, `job ${i + 1}`, 'failure'));
  const t = setup({ 'checks.listForRef': { total_count: 130, check_runs: many } }, { env: { SHA } });
  await t.go();
  const answer = JSON.parse(t.read('report.json'));
  assert.equal(answer.failed.length, 10);
  assert.deepEqual(answer.truncated.slice(0, 2), ['check runs: the first 13 of 130 read', 'failed runs: 10 of 13 shown']);
  assert.equal(t.core.outputs.failed, '13');
  assert.match(t.read('report.md'), /^# Checks on abcdef1: 13 failed\n/);
  assert.equal(t.called('actions.downloadJobLogsForWorkflowRun').length, 10);
});

test('a log line with backticks cannot close its fence, nor a step its code span', async () => {
  const log = ['##[group]Run echo `date`', '##[endgroup]', 'here ``` there', '##[error]boom'].join('\n');
  const t = setup({ 'checks.listForRef': runs(run(1, 'Test', 'failure')), 'actions.downloadJobLogsForWorkflowRun': log }, { env: { SHA } });
  await t.go();
  const md = t.read('report.md');
  assert.match(md, /Step: `` Run echo `date` ``\n\n````\nhere ``` there\n##\[error\]boom\n````\n/);
});

test('a log GitHub answers as bytes is read as text', async () => {
  const t = setup({
    'checks.listForRef': runs(run(1, 'Test', 'failure')),
    'actions.downloadJobLogsForWorkflowRun': new TextEncoder().encode('one\n##[error]two').buffer,
  }, { env: { SHA } });
  await t.go();
  assert.deepEqual(JSON.parse(t.read('report.json')).failed[0].log, ['one', '##[error]two']);
});

test('asked by a pull request: its head is read, and the number answered', async () => {
  const t = setup({ 'pulls.get': { number: 12, head: { sha: SHA } }, 'checks.listForRef': runs(run(1, 'Test', 'success')) }, { env: { NUMBER: '12' } });
  await t.go();
  assert.deepEqual(t.called('pulls.get'), [{ owner: 'kubed-io', repo: 'selenium-flow', pull_number: 12 }]);
  assert.equal(t.called('checks.listForRef')[0].ref, SHA);
  const answer = JSON.parse(t.read('report.json'));
  assert.deepEqual([answer.number, answer.sha], [12, SHA]);
});

test('asked by nothing: the event pull request head, else the commit of the run', async () => {
  const onPr = setup({ 'checks.listForRef': runs() }, { payload: { pull_request: { head: { sha: SHA } } } });
  await onPr.go();
  assert.equal(onPr.called('checks.listForRef')[0].ref, SHA);
  assert.equal(onPr.called('pulls.get').length, 0);
  const onPush = setup({ 'checks.listForRef': runs() }, { sha: 'f00d' });
  await onPush.go();
  assert.equal(onPush.called('checks.listForRef')[0].ref, 'f00d');
});

test('a wrong input fails the step before any request, and writes nothing', async () => {
  const cases = [
    [{ NUMBER: '12', SHA }, 'give number or sha, not both'],
    [{ NUMBER: '-1' }, 'number is not a positive whole number'],
    [{ NUMBER: 'x' }, 'number is not a positive whole number'],
    [{ SHA: 'main' }, 'sha is not a commit id in lower-case hex'],
    [{ SHA: SHA.toUpperCase() }, 'sha is not a commit id in lower-case hex'],
  ];
  for (const [env, why] of cases) {
    const t = setup({}, { env });
    await t.go();
    assert.deepEqual(t.core.failures, [why], JSON.stringify(env));
    assert.deepEqual(t.github.calls, []);
    assert.equal(t.has('report.json'), false);
  }
  // a 0 is no number, as the callers that leave it unset send it
  const zero = setup({ 'checks.listForRef': runs() }, { env: { NUMBER: '0', SHA } });
  await zero.go();
  assert.deepEqual(zero.core.failures, []);
});
