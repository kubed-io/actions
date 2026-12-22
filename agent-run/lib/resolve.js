// What agent-run hands issue-agent, worked out before anything is posted: the role's settings
// and schema as paths that exist, the session, and the agent's address.
//
// `agent` is a role's name and nothing else, so a dispatch never carries a path. A name ending
// in `-<digits>` is refused: the address `<agent>-<number>` must read one way.

const fs = require('fs');
const path = require('path');

const NAME = /^[a-z][a-z0-9-]*$/;

function roleName(value, what) {
  if (!NAME.test(value) || /-\d+$/.test(value)) {
    throw new Error(`${what} must be a role's name (lowercase letters, digits and dashes, not ending in -<digits>), not ${JSON.stringify(value)}`);
  }
  return value;
}

const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();

// empty: the agent's own schema when it has one; a role's name: that role's, which must exist;
// `{...}`: inline JSON, passed as it is. issue-agent reads a path that does not exist as JSON
// text, so no path goes to it unless the file is there.
function schemaOf(roles, agent, output) {
  if (!output) {
    const own = path.join(roles, agent, 'schema.json');
    return isFile(own) ? own : '';
  }
  if (output.startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(output);
    } catch (err) {
      throw new Error(`output is not valid JSON: ${err.message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('output must be a JSON object');
    return output;
  }
  const file = path.join(roles, roleName(output, 'output'), 'schema.json');
  if (!isFile(file)) throw new Error(`output names ${output}, but ${file} does not exist`);
  return file;
}

// 0 or empty is no number, as the dispatching tool sends it
function numberOf(value) {
  if (value === '' || value === '0') return '';
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`number must be a positive whole number, not ${JSON.stringify(value)}`);
  return value;
}

function resolve({ roles, repository, agent, output, number, context }) {
  roleName(agent, 'agent');
  if (!roles) throw new Error('CLAUDE_ROLES is empty: agent-run runs on the claude runner only');
  const settings = path.join(roles, agent, 'settings.json');
  if (!isFile(settings)) throw new Error(`no role ${agent}: ${settings} does not exist`);
  const schema = schemaOf(roles, agent, output);
  const n = numberOf(number);
  const name = n ? `${agent}-${n}` : agent;
  return {
    settings,
    schema,
    number: n,
    // issue-agent reads an empty number as the event's issue or PR, which a workflow_call
    // from an issue event has; 0 is truthy to its `||` and no thread to its scripts
    issue_agent_number: n || '0',
    session_key: context || (n ? name : ''),
    // GitHub's names are case-insensitive: one agent has one address however it was typed
    address: `${repository.split('/').pop().toLowerCase()}/${name}`,
  };
}

async function run({ core, env = process.env }) {
  try {
    const out = resolve({
      roles: env.CLAUDE_ROLES || '',
      repository: env.GITHUB_REPOSITORY || '',
      agent: env.AGENT || '',
      output: (env.OUTPUT || '').trim(),
      number: (env.NUMBER || '').trim(),
      context: env.CONTEXT || '',
    });
    for (const [k, v] of Object.entries(out)) core.setOutput(k, v);
    core.info(`${out.address}: ${out.settings}${out.schema.startsWith('{') ? ', inline schema' : out.schema ? `, ${out.schema}` : ', no role schema'}`);
  } catch (err) {
    core.setFailed(err.message);
  }
}

// whose messages count: the runner's owner and bots, and the App's bot, which sends n8n's
// dispatches, by id (how issue-agent trusts a bot) and by login (how Claude Code allows one)
async function bot({ github, core, env = process.env }) {
  const login = `${env.APP_SLUG}[bot]`;
  try {
    const { data } = await github.rest.users.getByUsername({ username: login });
    const ids = [env.CLAUDE_OWNER_ID, env.CLAUDE_TRUSTED_BOTS, String(data.id), login]
      .flatMap((v) => (v || '').split(','))
      .map((v) => v.trim())
      .filter(Boolean);
    core.setOutput('trusted', ids.join(','));
  } catch (err) {
    core.setFailed(`${login} could not be read: ${err.message}`);
  }
}

module.exports = { resolve, run, bot };
