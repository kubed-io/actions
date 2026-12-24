// Issue forms (.github/ISSUE_TEMPLATE/*.yml, already parsed) as JSON schemas for an agent's
// output, and an item filled against one as the issue GitHub would file from the form. An issue
// type's pinned fields (Priority, Target date) are filled beside the form's own, and filed as
// GitHub's issue fields.
//
// What can be filed is one flat list of names. `<type>` (`task`) is the type's base, which no
// file gives: a title, a free description and the type's fields. `<type>:<kind>` (`task:code`) is
// one form of that type: its questions in place of the description.

// a field's key: its id, or its label as GitHub would slug it when it has none
const keyOf = (f) => f.id || String(f.attributes?.label || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The fields an agent fills: no markdown, and no checkboxes that are only an attestation by
// the person filing (every option required, "I searched the open issues")
function fields(form) {
  return (form.body || []).filter((f) => {
    if (f.type === 'markdown') return false;
    if (f.type === 'checkboxes') {
      const opts = f.attributes?.options || [];
      return opts.length && !opts.every((o) => o.required);
    }
    return true;
  });
}

function fieldSchema(f) {
  const a = f.attributes || {};
  const base = { title: a.label, ...(a.description ? { description: a.description } : {}) };
  if (f.type === 'dropdown') {
    const opts = a.options || [];
    return a.multiple
      ? { ...base, type: 'array', items: { type: 'string', enum: opts }, uniqueItems: true }
      : { ...base, type: 'string', enum: opts };
  }
  if (f.type === 'checkboxes') {
    const props = Object.fromEntries((a.options || []).map((o) => [o.label, { type: 'boolean' }]));
    return { ...base, type: 'object', properties: props, required: (a.options || []).filter((o) => o.required).map((o) => o.label), additionalProperties: false };
  }
  // input and textarea; a placeholder is an example, never a value
  return { ...base, type: 'string', ...(a.placeholder ? { examples: [String(a.placeholder)] } : {}) };
}

// The issue types of a repository and the fields pinned to each. The repository is asked, as its
// owner may be a person. No repository permission reads pinnedFields: without the organisation's,
// GitHub answers the types with null for it, and an error.
const TYPES_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    issueTypes(first: 50) {
      nodes {
        name
        description
        isEnabled
        pinnedFields {
          __typename
          ... on IssueFieldCommon { name description fullDatabaseId }
          ... on IssueFieldSingleSelect { options { name } }
        }
      }
    }
  }
}`;

const FIELD_KINDS = { IssueFieldSingleSelect: 'select', IssueFieldDate: 'date', IssueFieldText: 'text', IssueFieldNumber: 'number' };

// The fields the flow writes itself, by slug: an agent neither sees nor fills them
const FLOW_FIELDS = ['stage'];

// a type's or a file's name as part of a name: lower case, a dash for anything else
const slug = (s) => String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The fields pinned to `type`, from GitHub's {data, errors} for TYPES_QUERY, and `why` some could
// not be read, empty when all were. A field of any other kind is left out.
function pinnedTo(type, answer) {
  if (!type) return { pinned: [], why: '' };
  const said = [...new Set((answer?.errors || []).map((e) => e?.message).filter(Boolean))].join('; ');
  const nodes = answer?.data?.repository?.issueTypes?.nodes;
  if (!Array.isArray(nodes)) return { pinned: [], why: said || 'GitHub sent no issue types' };
  const found = nodes.find((t) => String(t?.name).toLowerCase() === String(type).toLowerCase());
  if (!found) return { pinned: [], why: said || `there is no issue type ${type}` };
  const got = found.pinnedFields;
  const all = Array.isArray(got) && got.every(Boolean);
  const pinned = (got || []).filter((f) => FIELD_KINDS[f?.__typename] && !FLOW_FIELDS.includes(slug(f.name))).map((f) => {
    const kind = FIELD_KINDS[f.__typename];
    return { name: f.name, id: Number(f.fullDatabaseId), kind, description: f.description || '', ...(kind === 'select' ? { options: (f.options || []).map((o) => o.name) } : {}) };
  }).filter((f) => f.kind !== 'select' || f.options.length);
  return { pinned, why: all ? '' : said || `GitHub sent no fields for the type ${type}` };
}

// Each pinned field by the key an agent fills it under: its name slugged as a label is, behind
// `field_` when the form or an earlier field has that key
function fieldKeys(form, pinned) {
  const taken = new Set(['', 'title', ...(form.body || []).map(keyOf)]);
  return pinned.map((f) => {
    let key = keyOf({ attributes: { label: f.name } });
    while (taken.has(key)) key = `field_${key}`;
    taken.add(key);
    return [key, f];
  });
}

function pinnedSchema(f) {
  const description = [
    f.description.trim().replace(/[^.!?]$/, '$&.'),
    f.kind === 'date' ? 'A date as YYYY-MM-DD.' : '',
    'Leave it out unless the person asking gave it or it is plain from the issue; never guess it.',
  ].filter(Boolean).join(' ');
  return { title: f.name, description, type: f.kind === 'number' ? 'number' : 'string', ...(f.kind === 'select' ? { enum: f.options } : {}) };
}

// The pinned fields an item fills, as GitHub's issue_field_values with each field's name, and a
// line in `wrong` for each value GitHub would not take
function fieldValues(form, pinned, item) {
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
  const values = [];
  const wrong = [];
  for (const [key, f] of fieldKeys(form, pinned)) {
    const v = item[key];
    if (v == null || (typeof v === 'string' && !v.trim())) continue;
    let must = '';
    if (f.kind === 'select') must = f.options.includes(v) ? '' : `one of: ${f.options.join(', ')}`;
    else if (f.kind === 'number') must = Number.isFinite(v) ? '' : 'a number';
    else if (typeof v !== 'string') must = 'text';
    else if (f.kind === 'date') must = isDate(v) ? '' : 'a date as YYYY-MM-DD';
    if (must) wrong.push(`${key} must be ${must}`);
    else values.push({ name: f.name, field_id: f.id, value: v });
  }
  return { values, wrong };
}

// One form as the schema of one issue to file from it, with the fields pinned to its type
function toSchema(form, pinned = []) {
  const fs = fields(form);
  const properties = {
    title: { type: 'string', description: `The issue's title${form.title ? `, without the form's "${form.title.trim()}" prefix` : ''}.` },
    ...Object.fromEntries(fs.map((f) => [keyOf(f), fieldSchema(f)])),
    ...Object.fromEntries(fieldKeys(form, pinned).map(([k, f]) => [k, pinnedSchema(f)])),
  };
  const required = ['title', ...fs.filter((f) => f.validations?.required).map(keyOf)];
  return { type: 'object', title: form.name, ...(form.description ? { description: form.description } : {}), properties, required, additionalProperties: false };
}

// The issue types of GitHub's {data, errors} for TYPES_QUERY that an issue can have, each a name
// and a description; none when they could not be read
function typesOf(answer) {
  const nodes = answer?.data?.repository?.issueTypes?.nodes;
  return (Array.isArray(nodes) ? nodes : []).filter((t) => t?.name && t.isEnabled !== false).map((t) => ({ name: String(t.name), description: t.description || '' }));
}

// The name a form is filed under: its type, then its file stem without the type in front
// (`task-code.yml` of type Task is `task:code`). The form's own `type:` decides, so a file not
// named for its type keeps its whole stem (`task:agent-task`). A form with no type has no name.
function nameOf({ file, form }) {
  const type = slug(form?.type);
  if (!type) return '';
  const stem = slug(String(file).replace(/\.ya?ml$/i, ''));
  return `${type}:${stem.startsWith(`${type}-`) ? stem.slice(type.length + 1) : stem}`;
}

// A type's base as a form: no file, and one question, whose answer is the whole body
function baseForm(type) {
  return {
    name: type.name,
    ...(type.description ? { description: type.description } : {}),
    type: type.name,
    free: true,
    body: [{
      type: 'textarea',
      id: 'description',
      attributes: { label: 'Description', description: "The issue's body, in GitHub-flavoured markdown: what it is about, and what done looks like." },
      validations: { required: true },
    }],
  };
}

// Every name an issue can be filed under, with its line of description and its form: each type's
// base, then its kinds by name. The types are GitHub's, in its order, then any that only a form
// names. Of two files that come to one name, the first by file name is it.
function names(forms, answer) {
  const sorted = [...forms].filter((f) => nameOf(f)).sort((x, y) => String(x.file).localeCompare(String(y.file)));
  const types = typesOf(answer);
  for (const f of sorted) {
    if (!types.some((t) => slug(t.name) === slug(f.form.type))) types.push({ name: String(f.form.type), description: '' });
  }
  const out = [];
  for (const t of types) {
    out.push({ name: slug(t.name), type: t.name, kind: '', file: '', description: t.description, form: baseForm(t) });
    const kinds = sorted.filter((f) => slug(f.form.type) === slug(t.name))
      .map((f) => ({ name: nameOf(f), type: t.name, kind: nameOf(f).slice(slug(t.name).length + 1), file: String(f.file).replace(/\.ya?ml$/i, ''), description: f.form.description || f.form.name || '', form: f.form }))
      .filter((k, i, all) => all.findIndex((o) => o.name === k.name) === i)
      .sort((x, y) => x.name.localeCompare(y.name));
    out.push(...kinds);
  }
  return out;
}

// The entry of `names` for a name, in any case; null when there is none
function named(forms, answer, name) {
  const asked = String(name ?? '').trim().toLowerCase();
  return (asked && names(forms, answer).find((n) => n.name === asked)) || null;
}

// what a caller is told when `named` finds nothing: the names there are
function noName(list, name) {
  return `no issue form named ${name}; the names are: ${list.map((n) => n.name).join(', ')}`;
}

// The forms whose `type:` is one of `types`, one per type: the first by file name
function byType(forms, types) {
  const out = {};
  for (const f of [...forms].sort((x, y) => x.file.localeCompare(y.file))) {
    const t = f.form.type;
    if (t && types.includes(t) && !out[t]) out[t] = f;
  }
  return out;
}

// The form a run is for: by `template` (a file stem), else by `type`
function pick(forms, { template, type }) {
  if (template) return forms.find((f) => f.file.replace(/\.ya?ml$/, '') === template) || null;
  if (type) return byType(forms, [type])[type] || null;
  return null;
}

// The proposal: sub-issues to suggest, each a type that has a form, a title and why
function catalog(forms, types) {
  const have = byType(forms, types);
  const names = types.filter((t) => have[t]);
  if (!names.length) return null;
  const desc = names.map((t) => `${t}: ${have[t].form.description || have[t].form.name}`).join('; ');
  return {
    type: 'object',
    properties: {
      sub_issues: {
        type: 'array',
        description: 'The sub-issues to suggest, in the order they should be done.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: names, description: `The issue type, which picks its form. ${desc}.` },
            title: { type: 'string', description: "The issue's title." },
            why: { type: 'string', description: 'One line: what this part is, and why it is its own issue.' },
          },
          required: ['type', 'title', 'why'],
          additionalProperties: false,
        },
      },
    },
    required: ['sub_issues'],
    additionalProperties: false,
  };
}

// An item filled against a form, as GitHub files the submitted form: the title prefix, then
// `### <label>` and the value for each field, in the form's order. A base's one answer is the
// body itself, under no heading.
function toIssue(form, item) {
  const prefix = form.title || '';
  const parts = [];
  if (form.free) parts.push(String(item[keyOf(form.body[0])] ?? '').trim());
  for (const f of form.free ? [] : form.body || []) {
    if (f.type === 'markdown') continue;
    const a = f.attributes || {};
    const v = item[keyOf(f)];
    let text;
    if (f.type === 'checkboxes') {
      text = (a.options || []).map((o) => `- [${v && v[o.label] ? 'x' : ' '}] ${o.label}`).join('\n');
    } else if (Array.isArray(v)) {
      text = v.length ? v.join(', ') : '';
    } else {
      text = v == null ? '' : String(v).trim();
    }
    if (!text) text = '_No response_';
    else if (a.render && f.type !== 'checkboxes') text = `\`\`\`${a.render}\n${text}\n\`\`\``;
    parts.push(`### ${a.label}\n\n${text}`);
  }
  const labels = Array.isArray(form.labels) ? form.labels : String(form.labels || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { title: `${prefix}${item.title || ''}`, body: parts.join('\n\n'), labels, type: form.type || '' };
}

module.exports = { keyOf, fields, TYPES_QUERY, FIELD_KINDS, FLOW_FIELDS, slug, pinnedTo, fieldKeys, pinnedSchema, fieldValues, toSchema, typesOf, nameOf, baseForm, names, named, noName, byType, pick, catalog, toIssue };
