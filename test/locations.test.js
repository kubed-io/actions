// Where a settings file or a schema lives is the caller's to say, so no action works one out
// from a name. Workflows under .github/ are callers and may; READMEs and test fixtures only show.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['.git', '.github', 'node_modules', 'test']);

// `settings.json` or `schema.json` as a path segment, on a line that interpolates or joins
const SEGMENT = /(^|[/'"`])(settings|schema)\.json/;
const JOINED = /\$\{|\$[A-Za-z_]|path\.(join|resolve)\(|\+\s*['"`]/;
const builds = (line) => SEGMENT.test(line) && JOINED.test(line);

function* files(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) yield* files(full);
    } else if (!entry.name.endsWith('.md')) {
      yield full;
    }
  }
}

test('the check sees a path built from a name, and not a file name of its own', () => {
  assert.ok(builds("const settings = path.join(collection, agent, 'settings.json');"));
  assert.ok(builds('settings: ${{ env.CLAUDE_ROLES }}/${{ inputs.agent }}/settings.json'));
  assert.ok(builds('schema="$ROLES/$AGENT/schema.json"'));
  assert.ok(!builds("path.join(env.RUNNER_TEMP, 'issue-agent-settings.json')"));
  assert.ok(!builds('path.join(dir, `${form}.schema.json`)'));
});

test('no action builds a path by joining a variable to settings.json or schema.json', () => {
  const found = [];
  for (const file of files(ROOT)) {
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (builds(line)) found.push(`${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(found, []);
});
