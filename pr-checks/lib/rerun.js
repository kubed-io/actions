// Re-runs a checks run's failed jobs, when someone who read the failure judged it not the
// change's (a flaky test, an outage). At most max_attempts runs in all, so a failure that
// comes back is left for a human, not retried forever. The run is named by its id, or else
// every failed run of a branch's head is one: a caller that knows only the branch never
// takes an id from the agent's output.

async function rerunOne({ github, context, core, run: r, max }) {
  if (r.status !== 'completed' || r.conclusion !== 'failure') {
    core.info(`run ${r.id} is ${r.status === 'completed' ? r.conclusion : r.status}: nothing to re-run`);
    return false;
  }
  if ((r.run_attempt || 1) >= max) {
    core.notice(`run ${r.id} already ran ${r.run_attempt} times, the most allowed: over to a human`);
    return false;
  }
  await github.rest.actions.reRunWorkflowFailedJobs({ ...context.repo, run_id: r.id });
  core.notice(`re-running the failed jobs of run ${r.id} (attempt ${(r.run_attempt || 1) + 1} of ${max})`);
  return true;
}

async function failedRuns({ github, context, core, ref }) {
  const { data } = await github.rest.repos.getBranch({ ...context.repo, branch: ref });
  const runs = await github.paginate(github.rest.actions.listWorkflowRunsForRepo, { ...context.repo, head_sha: data.commit.sha, status: 'failure', per_page: 100 });
  if (!runs.length) core.info(`no failed run on the head of ${ref}`);
  return runs;
}

async function run({ github, context, core, env = process.env }) {
  core.setOutput('rerun', 'false');
  const runId = Number(env.RUN_ID) || 0;
  const ref = (env.REF || '').trim();
  if (!runId && !ref) return core.info('no run to re-run');
  const max = Number(env.MAX_ATTEMPTS) || 2;
  const runs = runId
    ? [(await github.rest.actions.getWorkflowRun({ ...context.repo, run_id: runId })).data]
    : await failedRuns({ github, context, core, ref });
  let reran = false;
  for (const r of runs) reran = (await rerunOne({ github, context, core, run: r, max })) || reran;
  if (reran) core.setOutput('rerun', 'true');
}

module.exports = { run };
