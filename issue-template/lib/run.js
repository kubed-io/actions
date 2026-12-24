// issue-template's two github-script steps: fetch the forms and the issue types, then (after yq
// has made each form JSON) build the schema the run asked for.

const fs = require('fs');
const path = require('path');
const form = require('./form');

const DIR = '.github/ISSUE_TEMPLATE';

// where the forms live: left out, the organisation's .github; given empty, this repository
function repoOf(env, context) {
  const r = env.FORMS_REPO === '' ? `${context.repo.owner}/${context.repo.repo}` : env.FORMS_REPO;
  const [owner, repo] = r.split('/');
  if (!owner || !repo) throw new Error(`repo "${r}" is not owner/name`);
  return { owner, repo };
}

// beside the forms' folder: every JSON file in it is a form
const typesFile = (dir) => path.join(path.dirname(dir), 'issue-types.json');

// GitHub's answer on the issue types, as {data, errors}. It never throws: a schema with no issue
// fields is worth more than none.
async function readTypes(github, { owner, repo }) {
  try {
    return { data: await github.graphql(form.TYPES_QUERY, { owner, name: repo }) };
  } catch (e) {
    return { data: e.data, errors: e.errors || [{ message: e.message }] };
  }
}

async function fetch({ github, context, core, env = process.env }) {
  const { owner, repo } = repoOf(env, context);
  const out = env.FORMS_DIR;
  fs.mkdirSync(out, { recursive: true });
  let list;
  try {
    ({ data: list } = await github.rest.repos.getContent({ owner, repo, path: DIR }));
  } catch (e) {
    if (e.status === 404) return core.setFailed(`${owner}/${repo} has no ${DIR}`);
    throw e;
  }
  const files = (Array.isArray(list) ? list : []).filter((f) => f.type === 'file' && /\.ya?ml$/.test(f.name) && !/^config\.ya?ml$/.test(f.name));
  if (!files.length) return core.setFailed(`${owner}/${repo} has no issue forms in ${DIR}`);
  for (const f of files) {
    const { data } = await github.rest.repos.getContent({ owner, repo, path: f.path });
    fs.writeFileSync(path.join(out, f.name), Buffer.from(data.content, 'base64'));
  }
  fs.writeFileSync(typesFile(out), JSON.stringify(await readTypes(github, { owner, repo })));
  core.info(`${files.length} forms from ${owner}/${repo}: ${files.map((f) => f.name).join(', ')}`);
}

function build({ core, env = process.env }) {
  const dir = env.FORMS_DIR;
  const forms = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
    .map((n) => ({ file: n.replace(/\.json$/, ''), form: JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')) }));
  const types = (env.TYPES || '').split(',').map((s) => s.trim()).filter(Boolean);
  const answer = fs.existsSync(typesFile(dir)) ? JSON.parse(fs.readFileSync(typesFile(dir), 'utf8')) : null;
  const all = form.names(forms, answer);
  core.setOutput('names', JSON.stringify(all.map(({ name, description }) => ({ name, description }))));
  let schema;
  let chosen = null;
  let fields = { pinned: [], why: '' };
  const name = (env.NAME || '').trim();
  if (name || env.TEMPLATE || env.TYPE) {
    if (name) {
      const entry = form.named(forms, answer, name);
      if (!entry) return core.setFailed(form.noName(all, name));
      // a base has no file: it is kept under its name, apart from any form of that stem
      chosen = { file: entry.file || `base-${entry.name}`, form: entry.form, name: entry.name, template: entry.file };
    } else {
      chosen = form.pick(forms, { template: env.TEMPLATE, type: env.TYPE });
      if (!chosen) return core.setFailed(`no form ${env.TEMPLATE ? `named ${env.TEMPLATE}` : `of type ${env.TYPE}`} among ${forms.map((f) => f.file).join(', ')}`);
      chosen = { ...chosen, name: form.nameOf(chosen), template: chosen.file.replace(/\.ya?ml$/, '') };
    }
    fields = form.pinnedTo(chosen.form.type, answer);
    if (fields.why) core.warning(`the issue fields of ${chosen.form.type} could not be read (${fields.why}); the schema is without them`);
    schema = form.toSchema(chosen.form, fields.pinned);
  } else {
    schema = form.catalog(forms, types);
    if (!schema) return core.setFailed(`no form of type ${types.join(' or ')} among ${forms.map((f) => f.file).join(', ')}`);
  }
  // named by what it holds, so two calls in one job keep both
  const write = (name, what) => {
    const file = path.join(path.dirname(dir), `${name}.json`);
    fs.writeFileSync(file, JSON.stringify(what, null, 2));
    return file;
  };
  core.setOutput('schema', write(`${chosen ? chosen.file : 'catalog'}.schema`, schema));
  // the form and its issue fields, for filing what the agent fills against them (file/)
  core.setOutput('form', chosen ? write(`${chosen.file}.form`, { ...chosen.form, issue_fields: fields.pinned }) : '');
  core.setOutput('fields_error', fields.why);
  core.setOutput('name', chosen ? chosen.name : '');
  core.setOutput('template', chosen ? chosen.template : '');
  core.setOutput('type', chosen?.form.type || '');
  core.setOutput('title_prefix', chosen?.form.title || '');
  const labels = chosen ? form.toIssue(chosen.form, {}).labels : [];
  core.setOutput('labels', labels.join(','));
  core.info(chosen ? `${chosen.file}: ${Object.keys(schema.properties).length} properties` : `catalog: ${schema.properties.sub_issues.items.properties.type.enum.join(', ')}`);
}

module.exports = { repoOf, fetch, build };
