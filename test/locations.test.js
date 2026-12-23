// Where a settings file or a schema lives is the caller's to say, so nothing here works one out
// from a name, a README's example included.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = new Set(['.git', 'node_modules']);
const FILES = new Set([
  // the old flow's reusable workflows still build role paths; they go when their callers go
  '.github/workflows/agent-issue.yml',
  '.github/workflows/agent-pr.yml',
  '.github/workflows/agent-review.yml',
  '.github/workflows/agent-renovate.yml',
  // this file's own cases are the paths it looks for
  'test/locations.test.js',
]);

// `settings.json` or `schema.json` as a path segment, or a file under `settings/` or `tasks/`, on a
// line that interpolates or joins
const SEGMENT = /(^|[/'"`])(settings|schema)\.json|\/(settings|tasks)\/[^'"`]*?\.json/;
const JOINED = /\$\{|\$[A-Za-z_]|path\.(join|resolve)\(|\+\s*['"`]/;
const builds = (line) => SEGMENT.test(line) && JOINED.test(line);

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!DIRS.has(entry.name)) yield* files(full);
    } else if (!FILES.has(path.relative(ROOT, full).split(path.sep).join('/'))) {
      yield full;
    }
  }
}

test('the check sees a path built from a name, and not a file name of its own', () => {
  assert.ok(builds("const settings = path.join(collection, agent, 'settings.json');"));
  assert.ok(builds('settings: ${{ env.CLAUDE_ROLES }}/${{ inputs.agent }}/settings.json'));
  assert.ok(builds('settings: ${{ env.CLAUDE_KUBED_RUNNER }}/settings/${{ inputs.agent }}.json'));
  assert.ok(builds('schema: ${{ env.CLAUDE_KUBED_RUNNER }}/tasks/${{ inputs.task }}.json'));
  assert.ok(builds('schema="$ROLES/$AGENT/schema.json"'));
  assert.ok(!builds("path.join(env.RUNNER_TEMP, 'issue-agent-settings.json')"));
  assert.ok(!builds('path.join(dir, `${form}.schema.json`)'));
});

test('no file builds a path by joining a variable to settings.json or schema.json', () => {
  const found = [];
  for (const file of files(ROOT)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (builds(line)) found.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(found, []);
});
