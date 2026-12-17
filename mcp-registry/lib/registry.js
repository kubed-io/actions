// The MCP Registry steps' pure half: the version stamped into server.json, the check that the
// tag's commit carried it, and whether the registry already holds it. action.yml runs
// mcp-publisher around these; nothing here holds or sees the key.
//
// A registry version can never be changed or withdrawn, and the registry sorts by semver, so
// a prerelease published after a final would become the latest for good: prereleases skip.

const fs = require('fs');
const path = require('path');

const REGISTRY = 'https://registry.modelcontextprotocol.io';

const isPrerelease = (tag) => tag.includes('-');

const versionFromTag = (tag) => tag.replace(/^v/, '');

const isOci = (pkg) => pkg.registryType === 'oci';

// the tag is everything after the last `:` that follows the last `/`, so a registry's port
// (localhost:5000/x) is never mistaken for it
function splitImage(identifier) {
  const slash = identifier.lastIndexOf('/');
  const colon = identifier.lastIndexOf(':');
  return colon > slash ? [identifier.slice(0, colon), identifier.slice(colon + 1)] : [identifier, ''];
}

function stampVersion(server, version) {
  const out = structuredClone(server);
  out.version = version;
  for (const pkg of out.packages || []) {
    if (isOci(pkg)) pkg.identifier = `${splitImage(pkg.identifier)[0]}:v${version}`;
    else pkg.version = version;
  }
  return out;
}

function checkVersion(server, tag) {
  const want = versionFromTag(tag);
  const found = [server.version];
  for (const pkg of server.packages || []) {
    found.push(isOci(pkg) ? versionFromTag(splitImage(pkg.identifier)[1]) : pkg.version);
  }
  const wrong = found.find((v) => v !== want);
  if (wrong !== undefined) {
    throw new Error(`server.json is at ${wrong}, the tag is ${want}: the release commit did not carry server.json`);
  }
}

const publishDecision = (existing, version) => (existing.includes(version) ? 'already-published' : 'publish');

const readServer = (file) => JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));

const writeServer = (file, server) => fs.writeFileSync(path.resolve(file), `${JSON.stringify(server, null, 2)}\n`);

const entryUrl = (name, version) => `${REGISTRY}/v0.1/servers/${encodeURIComponent(name)}/versions/${version}`;

// a name the registry has never seen answers 404, the same as no versions. The list answers a
// page at a time: metadata.nextCursor names the next, and is absent on the last
async function existingVersions(name, fetchFn) {
  const base = `${REGISTRY}/v0.1/servers/${encodeURIComponent(name)}/versions`;
  const versions = [];
  let cursor = '';
  const seen = new Set();
  do {
    const res = await fetchFn(cursor ? `${base}?cursor=${encodeURIComponent(cursor)}` : base);
    if (res.status === 404) return versions;
    if (!res.ok) throw new Error(`The registry answered ${res.status} for ${name}'s versions: ${await res.text()}`);
    const body = await res.json();
    versions.push(...(body.servers || []).map((s) => s.server.version));
    cursor = body.metadata?.nextCursor || '';
    if (cursor && seen.has(cursor)) throw new Error(`registry returned the cursor ${cursor} twice`);
    seen.add(cursor);
  } while (cursor);
  return versions;
}

function resultOf({ dryRun, decision, publish }) {
  if (!decision) return 'failed';
  if (dryRun) return 'dry-run';
  if (decision === 'already-published') return 'already-published';
  return publish === 'success' ? 'published' : 'failed';
}

function summaryMarkdown({ name, version, result, tag }) {
  const md = [`## MCP Registry: ${name || tag}`, ''];
  if (result === 'skipped-prerelease') {
    md.push(`${tag} is a prerelease: nothing goes to the registry.`, '');
    return md.join('\n');
  }
  md.push('| Name | Version | Result |', '| --- | --- | --- |', `| ${name} | ${version} | ${result} |`, '');
  if (result === 'published' || result === 'already-published') md.push(`[The registry entry](${entryUrl(name, version)})`, '');
  return md.join('\n');
}

async function runVersion({ core, env = process.env }) {
  try {
    const file = env.SERVER_JSON || 'server.json';
    const version = versionFromTag(env.VERSION || '');
    if (!version) throw new Error('No version: set the version input');
    writeServer(file, stampVersion(readServer(file), version));
    core.setOutput('version', version);
    core.info(`${file}: ${version}`);
  } catch (err) {
    core.setFailed(err.message);
  }
}

// one entry point per step of the publish, chosen by PHASE: gate, prepare, decide, summary
async function runPublish({ core, env = process.env, fetch: fetchFn = globalThis.fetch }) {
  const tag = env.TAG || '';
  const dryRun = env.DRY_RUN === 'true';
  try {
    switch (env.PHASE) {
      case 'gate': {
        if (!tag) throw new Error('No tag: set the tag input');
        const skip = isPrerelease(tag);
        core.setOutput('skip', String(skip));
        if (skip) {
          core.setOutput('outcome', 'skipped-prerelease');
          core.setOutput('version', versionFromTag(tag));
          await core.summary.addRaw(summaryMarkdown({ tag, result: 'skipped-prerelease' })).write();
        }
        return;
      }
      case 'prepare': {
        const file = env.SERVER_JSON || 'server.json';
        let server = readServer(file);
        // a dry run checks out a branch whose server.json still holds the last release
        if (dryRun) {
          server = stampVersion(server, versionFromTag(tag));
          writeServer(file, server);
        } else {
          checkVersion(server, tag);
        }
        core.setOutput('name', server.name);
        core.setOutput('version', server.version);
        return;
      }
      case 'decide': {
        const existing = await existingVersions(env.NAME, fetchFn);
        const decision = publishDecision(existing, env.VERSION);
        core.setOutput('decision', decision);
        core.info(`${env.NAME} ${env.VERSION}: ${decision} (the registry holds ${existing.length} version(s))`);
        return;
      }
      case 'summary': {
        const result = resultOf({ dryRun, decision: env.DECISION, publish: env.PUBLISH });
        core.setOutput('outcome', result);
        await core.summary.addRaw(summaryMarkdown({ name: env.NAME, version: env.VERSION, result, tag })).write();
        return;
      }
      default:
        throw new Error(`Unknown PHASE ${env.PHASE}`);
    }
  } catch (err) {
    core.setFailed(err.message);
  }
}

module.exports = {
  isPrerelease,
  versionFromTag,
  stampVersion,
  checkVersion,
  publishDecision,
  existingVersions,
  summaryMarkdown,
  runVersion,
  runPublish,
};
