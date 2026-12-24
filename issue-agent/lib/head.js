// The commit the checkout is at when the agent ends, Gather's head when there is no checkout to
// ask. A push brought in during the turn moves it past that head, and the line comments of the
// output are on this commit (comment/end's `review_sha`).

async function run({ core, exec, env = process.env }) {
  const { stdout } = await exec.getExecOutput('git', ['rev-parse', 'HEAD'], { cwd: env.GITHUB_WORKSPACE, silent: true, ignoreReturnCode: true });
  core.setOutput('reviewed_sha', (stdout || '').trim() || env.HEAD_SHA || '');
}

module.exports = { run };
