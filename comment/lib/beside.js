// What a turn writes beside its answer: its notes in the description, and its replies to review
// threads. Between comment/start and comment/end the turn only leaves them (parts.js), and they are
// written here, on the token comment/end is given: the turn's own may have died while it ran, since
// an App token lasts an hour.
//
// None of it is the answer, so what GitHub refuses is a warning and never fails the job.

const notes = require('../../issue-agent/lib/notes');
const threads = require('../../issue-agent/lib/threads');
const parts = require('./parts');

async function write({ github, context, core, dir, number }) {
  const left = parts.takeBeside(dir);
  if (left.notes) {
    try {
      await notes.keep({ github, context, number, notes: left.notes });
    } catch (e) {
      core.warning(`the notes on #${number} were not kept: ${e.message}`);
    }
  }
  for (const answer of left.threads) {
    try {
      await threads.answer({ github, core, answers: [answer] });
    } catch (e) {
      core.warning(`thread ${answer?.id} was not answered: ${e.message}`);
    }
  }
}

module.exports = { write };
