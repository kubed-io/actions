// On a pull request: answers review threads the way the agent decided (a reply, and a
// resolve when it fixed or settled one). A reply and its resolve happen together, never one
// without the other.
//
// The answers are the action's own `threads` field, or the task's `output.threads` when its
// schema has that key (setup.js then adds no field of its own): the same shape either way.

const { TAG } = require('./state');
const fs = require('fs');
const { gql } = require('./util');

function structured(env) {
  return env.STRUCTURED_FILE ? JSON.parse(fs.readFileSync(env.STRUCTURED_FILE, 'utf8')) : {};
}

// what the turn answered, in the field its schema put it
function answersOf(env) {
  const out = structured(env);
  const answers = env.THREADS_FROM === 'output' ? out.output?.threads : out.threads;
  return Array.isArray(answers) ? answers : [];
}

async function run({ github, core }) {
  await answer({ github, core, answers: answersOf(process.env) });
}

async function answer({ github, core, answers }) {
  for (const t of answers) {
    // tagged, so the review GitHub wraps a reply in reads as the agent's own next run
    await github.graphql(gql('reply-thread'), { thread: t.id, body: `${t.reply}\n\n${TAG}` });
    if (t.resolve) await github.graphql(gql('resolve-thread'), { thread: t.id });
    core.info(`thread ${t.id}: replied${t.resolve ? ' and resolved' : ''}`);
  }
}

module.exports = { answersOf, answer, run };
