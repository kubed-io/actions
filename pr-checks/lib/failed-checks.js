// The core of the failure summary (PROC-24): what failed on a head, from what GitHub answers, in
// a bounded answer that says what it cut. Not a workflow: GitHub · summarise failed checks pastes
// it into its Code nodes at its include lines, and the pr-checks/report action is to port it,
// held equal by a parity test as issue-form.js is. Plain code, so both can take it: no import, no
// export, no request; the caller reads GitHub and hands the answers in.

// the conclusions of a check run that failed, as pr-checks/report counts them
const FAILING = ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'];
// what one answer may hold: runs shown, annotations a run, characters of a message, of the details
// and of a log line, and lines of a log
const LIMITS = { runs: 10, annotations: 5, message: 300, details: 600, line: 200, lines: 30 };

function textOf(v) {
  return typeof v === 'string' ? v : '';
}

// a cut string, and whether it was cut
function capped(s, max) {
  const t = textOf(s);
  return t.length > max ? [t.slice(0, max), true] : [t, false];
}

// the list a read answered: the list itself, or the whole response of an HTTP node with it as body
function listOf(answer) {
  if (Array.isArray(answer)) return answer;
  if (answer !== null && typeof answer === 'object' && Array.isArray(answer.body)) return answer.body;
  return null;
}

// why a read failed, from the error item n8n gives: the message GitHub gave, else n8n own
function unreadOf(answer) {
  if (answer === null || typeof answer !== 'object' || !answer.error) return '';
  const e = answer.error;
  return typeof e === 'string' ? e : textOf(e.description) || textOf(e.message) || 'the request failed';
}

// The check runs of a head, as GitHub lists them, in; the failed ones to read more of, and the rest
// counted: passed is every completed run that did not fail, pending every run not completed.
function pickFailures(body, sha) {
  const b = body !== null && typeof body === 'object' ? body : {};
  const runs = Array.isArray(b.check_runs) ? b.check_runs.filter((r) => r !== null && typeof r === 'object') : [];
  const total = Number.isSafeInteger(b.total_count) ? b.total_count : runs.length;
  const done = runs.filter((r) => r.status === 'completed');
  const failing = done.filter((r) => FAILING.includes(r.conclusion));
  const truncated = [];
  if (total > runs.length) truncated.push('check runs: the first ' + runs.length + ' of ' + total + ' read');
  if (failing.length > LIMITS.runs) truncated.push('failed runs: ' + LIMITS.runs + ' of ' + failing.length + ' shown');
  return {
    sha: textOf(sha),
    picks: failing.slice(0, LIMITS.runs).map((r) => ({
      id: Number.isSafeInteger(r.id) ? r.id : 0,
      name: textOf(r.name),
      conclusion: textOf(r.conclusion),
      app: textOf(r.app?.slug),
      url: textOf(r.html_url),
      title: capped(r.output?.title, LIMITS.message)[0]
    })),
    passed: done.length - failing.length,
    pending: runs.length - done.length,
    truncated
  };
}

// The annotations of one run in: its failures, then its warnings, the first few, each capped.
// A notice is never a failure. total counts the failures and warnings.
function annotationsOf(answer) {
  const unread = unreadOf(answer);
  if (unread) return { shown: [], total: 0, cut: [], unread };
  const list = listOf(answer);
  if (!list) return { shown: [], total: 0, cut: [] };
  const kept = list.filter((a) => a !== null && typeof a === 'object' && (a.annotation_level === 'failure' || a.annotation_level === 'warning'));
  kept.sort((x, y) => (x.annotation_level === 'failure' ? 0 : 1) - (y.annotation_level === 'failure' ? 0 : 1));
  const cut = new Set();
  const take = (v, max, what) => {
    const [s, was] = capped(v, max);
    if (was) cut.add(what + ' cut at ' + max + ' characters');
    return s;
  };
  const shown = kept.slice(0, LIMITS.annotations).map((a) => ({
    path: take(a.path, LIMITS.line, 'annotation paths'),
    line: Number.isSafeInteger(a.start_line) ? a.start_line : 0,
    level: a.annotation_level,
    title: take(a.title, LIMITS.line, 'annotation titles'),
    message: take(a.message, LIMITS.message, 'annotation messages'),
    details: take(a.raw_details, LIMITS.details, 'annotation details')
  }));
  const counted = kept.length > LIMITS.annotations ? ['annotations: ' + LIMITS.annotations + ' of ' + kept.length + ' shown'] : [];
  return { shown, total: kept.length, cut: [...counted, ...cut] };
}

// One job log in, as text, or the whole response of an HTTP node with the text in data, where n8n
// puts a text answer, or in body: the step that failed and the end
// of its output, up to the last error before the job cleans up, with no clock and no colour. A log
// with no error keeps the end of the job. The runner masked its secrets before GitHub kept the log,
// and the mask is kept as it is.
function tailOf(answer) {
  const unread = unreadOf(answer);
  if (unread) return { step: '', lines: [], cut: [], unread };
  const text = typeof answer === 'string' ? answer : textOf(answer?.data) || textOf(answer?.body);
  if (text === '') return { step: '', lines: [], cut: [] };
  const all = text.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''));
  let end = all.findIndex((l) => l.startsWith('Post job cleanup.'));
  if (end < 0) end = all.length;
  const job = all.slice(0, end);
  const last = job.findLastIndex((l) => l.includes('##[error]'));
  let stop = last >= 0 ? last + 1 : job.length;
  while (stop > 0 && job[stop - 1].trim() === '') stop--;
  // the step the error is in: the last group that runs a step before it, its output after the
  // group that echoes its script
  let step = '';
  let from = 0;
  for (let i = stop - 1; i >= 0; i--) {
    if (!/^##\[group\]Run /.test(job[i])) continue;
    step = capped(job[i].replace(/^##\[group\]/, ''), LIMITS.line)[0];
    const closed = job.findIndex((l, j) => j > i && j < stop && l.startsWith('##[endgroup]'));
    from = closed >= 0 ? closed + 1 : i + 1;
    break;
  }
  const body = job.slice(from, stop);
  const cut = [];
  const kept = body.slice(-LIMITS.lines);
  if (body.length > kept.length) cut.push('log: the last ' + kept.length + ' of ' + body.length + ' lines of ' + (step ? 'its step' : 'the job'));
  let long = false;
  const lines = kept.map((l) => {
    const [s, was] = capped(l, LIMITS.line);
    long = long || was;
    return s;
  });
  if (long) cut.push('log lines cut at ' + LIMITS.line + ' characters');
  return { step, lines, cut };
}

// What pickFailures picked, and for each pick in its order the annotations read and the log read,
// in; the answer out: one entry a failed run, the counts, and every cut named by its run.
function summarise(picked, annotationAnswers, logAnswers) {
  const notes = Array.isArray(annotationAnswers) ? annotationAnswers : [];
  const logs = Array.isArray(logAnswers) ? logAnswers : [];
  const truncated = [...picked.truncated];
  const failed = picked.picks.map((p, i) => {
    const a = annotationsOf(notes[i]);
    const l = tailOf(logs[i]);
    for (const c of [...a.cut, ...l.cut]) truncated.push(p.name + ': ' + c);
    const note = [a.unread ? 'no annotations: ' + a.unread : '', l.unread ? 'no log: ' + l.unread : ''].filter(Boolean).join('; ');
    return {
      name: p.name,
      conclusion: p.conclusion,
      app: p.app,
      url: p.url,
      title: p.title,
      annotations: a.shown,
      step: l.step,
      log: l.lines,
      note
    };
  });
  return { sha: picked.sha, failed, passed: picked.passed, pending: picked.pending, truncated };
}
