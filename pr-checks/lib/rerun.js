// Re-runs a checks run's failed jobs, when someone who read the failure judged it not the
// change's (a flaky test, an outage). At most max_attempts runs of a job in all, so a failure that
// comes back is left for a human, not retried forever. The run is named by its id, or else
// every failed run of a branch's head is one: a caller that knows only the branch never
// takes an id from the agent's output.

// How often the failed jobs of a run have run. A run's attempt also goes up when somebody re-runs
// another job of it, as a label does. GitHub carries the jobs that did not run into that attempt with the
// start they had, so the starts of a job tell its runs.
async function timesRun({ github, context, run: r }) {
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRun, { ...context.repo, run_id: r.id, filter: 'all', per_page: 100 });
  const failed = new Set(jobs.filter((j) => j.run_attempt === r.run_attempt && j.conclusion === 'failure').map((j) => j.name));
  return Math.max(1, ...[...failed].map((name) => new Set(jobs.filter((j) => j.name === name).map((j) => j.started_at)).size));
}

async function rerunOne({ github, context, core, run: r, max }) {
  if (r.status !== 'completed' || r.conclusion !== 'failure') {
    core.info(`run ${r.id} is ${r.status === 'completed' ? r.conclusion : r.status}: nothing to re-run`);
    return false;
  }
  const times = (r.run_attempt || 1) > 1 ? await timesRun({ github, context, run: r }) : 1;
  if (times >= max) {
    core.notice(`the failed jobs of run ${r.id} already ran ${times} times, the most allowed: over to a human`);
    return false;
  }
  await github.rest.actions.reRunWorkflowFailedJobs({ ...context.repo, run_id: r.id });
  core.notice(`re-running the failed jobs of run ${r.id} (run ${times + 1} of ${max})`);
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
