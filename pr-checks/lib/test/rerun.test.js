const test = require('node:test');
const assert = require('node:assert/strict');
const rerun = require('../rerun');
const fake = require('../../../issue-agent/lib/test/fake');

// the jobs of a run in all its attempts: GitHub carries a job that did not run again into the next
// attempt, with a new id and its first start
const job = (name, run_attempt, conclusion, started_at) => ({ name, run_attempt, status: 'completed', conclusion, started_at });
const failedTwice = [job('test', 1, 'failure', '11:23:30'), job('test', 2, 'failure', '11:40:10')];

function setup(run, jobs = failedTwice) {
  const github = fake.github({
    'actions.getWorkflowRun': run instanceof Error ? run : { id: 41, run_attempt: 1, status: 'completed', conclusion: 'failure', ...run },
    'actions.listJobsForWorkflowRun': jobs,
    'actions.reRunWorkflowFailedJobs': {},
  });
  const core = fake.core();
  const context = fake.context({});
  const go = (env = {}) => rerun.run({ github, context, core, env: { RUN_ID: '41', MAX_ATTEMPTS: '2', ...env } });
  const reran = () => github.calls.some((c) => c.name === 'actions.reRunWorkflowFailedJobs');
  return { go, core, reran, github };
}

test('a failed run on its first attempt: its failed jobs are re-run', async () => {
  const t = setup({});
  await t.go();
  assert.equal(t.reran(), true);
  assert.equal(t.github.calls.find((c) => c.name === 'actions.reRunWorkflowFailedJobs').params.run_id, 41);
  assert.equal(t.core.outputs.rerun, 'true');
});

test('a run already re-run as often as allowed is left for a human', async () => {
  const t = setup({ run_attempt: 2 });
  await t.go();
  assert.equal(t.reran(), false);
  assert.equal(t.core.outputs.rerun, 'false');
  assert.match(t.core.notices.join('\n'), /already ran 2 times/);
});

// kubed-io/hotline run 51940664792: a label had one job run again, between the failure and the ask
test('an attempt in which the failed job did not run is not counted', async () => {
  const t = setup({ run_attempt: 2 }, [
    job('PR Tasks', 1, 'success', '11:23:31'), job('test', 1, 'failure', '11:23:30'), job('results', 1, 'failure', '11:31:00'),
    job('PR Tasks', 2, 'success', '11:31:43'), job('test', 2, 'failure', '11:23:30'), job('results', 2, 'failure', '11:31:00'),
  ]);
  await t.go();
  assert.equal(t.reran(), true);
  const asked = t.github.calls.find((c) => c.name === 'actions.listJobsForWorkflowRun').params;
  assert.deepEqual([asked.run_id, asked.filter], [41, 'all']);
});

test('of several failed jobs, the one that ran most often counts', async () => {
  const t = setup({ run_attempt: 2 }, [
    job('test', 1, 'failure', '11:23:30'), job('lint', 1, 'success', '11:23:30'),
    job('test', 2, 'failure', '11:40:10'), job('lint', 2, 'failure', '11:40:10'),
  ]);
  await t.go();
  assert.equal(t.reran(), false);
});

test('max_attempts raises the limit', async () => {
  const t = setup({ run_attempt: 2 });
  await t.go({ MAX_ATTEMPTS: '3' });
  assert.equal(t.reran(), true);
});

test('a run that did not fail, or is still going, is not re-run', async () => {
  for (const run of [{ conclusion: 'success' }, { status: 'in_progress', conclusion: null }, { conclusion: 'cancelled' }]) {
    const t = setup(run);
    await t.go();
    assert.equal(t.reran(), false, JSON.stringify(run));
    assert.equal(t.core.outputs.rerun, 'false');
  }
});

test('no run id: nothing to do', async () => {
  const t = setup({});
  await t.go({ RUN_ID: '' });
  assert.equal(t.reran(), false);
  assert.equal(t.core.outputs.rerun, 'false');
});

// the runs GitHub lists for a head, filtered as its `status` asks
function branch(runs, jobs = failedTwice) {
  const github = fake.github({
    'repos.getBranch': (p) => ({ commit: { sha: `head-of-${p.branch}` } }),
    'actions.listWorkflowRunsForRepo': runs,
    'actions.listJobsForWorkflowRun': jobs,
    'actions.reRunWorkflowFailedJobs': {},
  });
  const core = fake.core();
  const go = (env = {}) => rerun.run({ github, context: fake.context({}), core, env: { REF: 'issue-12', MAX_ATTEMPTS: '2', ...env } });
  const reran = () => github.calls.filter((c) => c.name === 'actions.reRunWorkflowFailedJobs').map((c) => c.params.run_id);
  return { go, core, reran, github };
}
const failed = (id, over = {}) => ({ id, run_attempt: 1, status: 'completed', conclusion: 'failure', ...over });

test('with no run id, every failed run of the ref\'s head is re-run, once', async () => {
  const t = branch([failed(41), failed(42, { run_attempt: 2 }), failed(43)]);
  await t.go();
  const listed = t.github.calls.find((c) => c.name === 'actions.listWorkflowRunsForRepo').params;
  assert.deepEqual([listed.head_sha, listed.status], ['head-of-issue-12', 'failure']);
  assert.deepEqual(t.reran(), [41, 43], 'one that already ran twice is left');
  assert.equal(t.core.outputs.rerun, 'true');
  assert.match(t.core.notices.join('\n'), /run 42 already ran 2 times/);
});

test('a head with no failed run re-runs nothing', async () => {
  const t = branch([]);
  await t.go();
  assert.deepEqual(t.reran(), []);
  assert.equal(t.core.outputs.rerun, 'false');
});

test('a run id is taken over the ref', async () => {
  const t = branch([failed(41)]);
  const one = setup({});
  await one.go({ REF: 'issue-12' });
  assert.equal(one.reran(), true);
  assert.ok(!one.github.calls.some((c) => c.name === 'actions.listWorkflowRunsForRepo'));
  await t.go({ REF: '' });
  assert.deepEqual(t.reran(), []);
});
