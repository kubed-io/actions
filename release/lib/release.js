// The release step's pure half: the files to attach, the prerelease flags, the release body
// with its CI badges, and the step summary. action.yml creates the release from the outputs.
//
// ASSETS_DIR holds the downloaded artifacts: a folder each, or a lone artifact's files flat in
// it (download-artifact makes no folder when only one matches). Every file at any depth is an
// asset named by its basename, so no two may share one.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function collectFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const files = [];
  const seen = new Map();
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(relPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (seen.has(entry.name)) {
        throw new Error(`${entry.name} is at ${seen.get(entry.name)} and at ${relPath}: an asset name must be unique`);
      }
      seen.set(entry.name, relPath);
      const file = path.resolve(dir, relPath);
      const bytes = fs.readFileSync(file);
      files.push({
        name: entry.name,
        path: file,
        size: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        // the first folder is the artifact's, when download-artifact made one
        artifact: rel ? rel.split('/')[0] : '',
      });
    }
  };
  walk('');
  return files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// a tag with a hyphen (v1.2.3-rc.1, v2-beta) is a prerelease, and a prerelease is never the latest
function releaseFlags(tag) {
  const prerelease = tag.includes('-');
  return { prerelease, makeLatest: prerelease ? 'false' : 'true' };
}

function badge(workflows, file, link) {
  const base = file.replace(/\.ya?ml$/, '');
  const alt = base.charAt(0).toUpperCase() + base.slice(1);
  return `[![${alt}](${workflows}/${file}/badge.svg)](${link})`;
}

const REGISTRY = 'https://registry.modelcontextprotocol.io';

function shBlock(label, cmd) {
  return [label, '```sh', cmd, '```'].join('\n');
}

// One label and one command per way in. PyPI, uvx and the MCP Registry never take a
// prerelease, so a prerelease never names them. The registry site has no page per server (one
// search page; /servers/<name> is a 404), so the link is the API entry for this release's version.
function installSection({ serverUrl, repository, tag, prerelease, pypi = '', image = '', mcpRegistry = '', note = '', files = [] }) {
  if (!pypi && !image) return '';
  const version = tag.replace(/^v/, '');
  const repoUrl = `${serverUrl}/${repository}`;
  const ways = [];
  if (pypi && !prerelease) {
    ways.push(shBlock(`PyPI · [${pypi}](https://pypi.org/project/${pypi}/${version}/)`, `pip install ${pypi}==${version}`));
    ways.push(shBlock('uvx', `uvx ${pypi}@${version}`));
  }
  if (image) ways.push(shBlock(`Docker Hub · [${image}:${tag}](https://hub.docker.com/r/${image})`, `docker pull ${image}:${tag}`));
  const wheels = files.map((f) => f.name).filter((n) => n.endsWith('.whl')).sort();
  if (wheels.length) ways.push(shBlock('The wheel on this release', wheels.map((n) => `pip install ${repoUrl}/releases/download/${tag}/${n}`).join('\n')));
  // a pip install of the tag only means something for a Python package
  if (pypi) ways.push(shBlock('From the tag', `pip install git+${repoUrl}.git@${tag}`));
  if (mcpRegistry && !prerelease) {
    ways.push(`MCP Registry · [${mcpRegistry}](${REGISTRY}/v0.1/servers/${encodeURIComponent(mcpRegistry)}/versions/${encodeURIComponent(version)})`);
  }
  const parts = ['## Install', ...ways];
  if (note.trim()) parts.push(note);
  return parts.join('\n\n');
}

// the run's own badge links to this run; the others to their workflow
function composeBody({ serverUrl, repository, runId, workflowRef, badges = [], notes = '', install = '', footer = '' }) {
  if (!notes.trim()) throw new Error('The release notes are missing or empty: the release-notes artifact must hold release-notes.md');
  const actions = `${serverUrl}/${repository}/actions`;
  const workflows = `${actions}/workflows`;
  const lines = [];
  const own = /\/\.github\/workflows\/([^@]+)@/.exec(workflowRef || '');
  if (own) lines.push(badge(workflows, own[1], `${actions}/runs/${runId}`));
  for (const file of badges) lines.push(badge(workflows, file, `${workflows}/${file}`));
  const parts = [];
  if (lines.length) parts.push(lines.join('\n'));
  parts.push(notes.trim());
  if (install.trim()) parts.push(install.trim());
  if (footer.trim()) parts.push(footer.trim());
  return parts.join('\n\n') + '\n';
}

function summaryMarkdown({ dryRun, tag, prerelease, body, files }) {
  const md = [dryRun ? `## Dry run: release ${tag}` : `## Release ${tag}`, ''];
  if (dryRun) md.push('Dry run: nothing was published.', '');
  md.push(`Prerelease: ${prerelease ? 'yes' : 'no'}`, '', '### Files', '');
  if (files.length) {
    md.push('| File | Size | SHA-256 |', '| --- | ---: | --- |');
    for (const f of files) md.push(`| ${f.name} | ${f.size} | \`${f.sha256}\` |`);
  } else {
    md.push('No files.');
  }
  md.push('', '### Body', '', body || '(none)', '');
  return md.join('\n');
}

async function run({ core, env = process.env }) {
  const tag = env.TAG || '';
  const dryRun = env.DRY_RUN === 'true';
  let prerelease = false;
  let files = [];
  let body = '';
  let failure;
  try {
    if (!tag) throw new Error('No tag: set the tag input');
    if (!env.OUT_DIR) throw new Error('No OUT_DIR to write the body to');
    const flags = releaseFlags(tag);
    prerelease = flags.prerelease;
    files = collectFiles(env.ASSETS_DIR);
    const notes = env.NOTES_FILE && fs.existsSync(env.NOTES_FILE) ? fs.readFileSync(env.NOTES_FILE, 'utf8') : '';
    body = composeBody({
      serverUrl: env.GITHUB_SERVER_URL,
      repository: env.GITHUB_REPOSITORY,
      runId: env.GITHUB_RUN_ID,
      workflowRef: env.GITHUB_WORKFLOW_REF,
      badges: (env.BADGES || '').split('\n').map((b) => b.trim()).filter(Boolean),
      notes,
      install: installSection({
        serverUrl: env.GITHUB_SERVER_URL,
        repository: env.GITHUB_REPOSITORY,
        tag,
        prerelease,
        pypi: (env.PYPI || '').trim(),
        image: (env.IMAGE || '').trim(),
        mcpRegistry: (env.MCP_REGISTRY || '').trim(),
        note: env.INSTALL_NOTE || '',
        files,
      }),
      footer: env.FOOTER || '',
    });
    fs.mkdirSync(env.OUT_DIR, { recursive: true });
    const bodyPath = path.resolve(env.OUT_DIR, 'body.md');
    fs.writeFileSync(bodyPath, body);
    core.setOutput('body_path', bodyPath);
    core.setOutput('files', files.map((f) => f.path).join('\n'));
    core.setOutput('files_json', JSON.stringify(files.map(({ name, size, sha256 }) => ({ name, size, sha256 }))));
    core.setOutput('prerelease', String(prerelease));
    core.setOutput('make_latest', flags.makeLatest);
    core.info(`${tag}: ${files.length} file(s), prerelease ${prerelease}`);
  } catch (err) {
    failure = err;
  }
  try {
    await core.summary.addRaw(summaryMarkdown({ dryRun, tag, prerelease, body, files })).write();
  } catch (err) {
    failure = failure || err;
  }
  if (failure) core.setFailed(failure.message);
}

module.exports = { collectFiles, releaseFlags, installSection, composeBody, summaryMarkdown, run };
