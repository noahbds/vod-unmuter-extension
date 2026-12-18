// Dev version. Pure: thousands of log lines told in about twenty sentences.
// Lines about one VOD (or one part of the extension) without a long silence
// are one episode; quiet episodes in a row become one sentence.
import { addSleep } from './sleep.js';
import { isRun } from './findings/runs.js';
import { span } from './findings/words.js';
import { isBusyStatus, isGoneStatus, severity } from './signals.js';

const SILENCE_MS = 5 * 6e4,
  WANTED = 20;
/** "1 part", "2 parts", with thousands separators. */
const some = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
/** A size in MB. */
const mb = (b) => `${(b / 1e6).toLocaleString('en', { maximumFractionDigits: b < 1e7 ? 1 : 0 })} MB`;
const AUTO = /auto-save/;

/** An event of the story before any line. */
const empty = (key, l) => ({
  key,
  vod: key.startsWith('#') ? '' : key,
  from: l.t,
  to: l.t,
  lines: 0,
  asked: 0,
  found: 0,
  gone: 0,
  busy: 0,
  failed: 0,
  checked: 0,
  left: 0,
  checks: 0,
  savedParts: 0,
  down: 0,
  compressed: 0,
  freed: 0,
  played: 0,
  unmuted: 0,
  muted: 0,
  newMuted: 0,
  naps: [],
  crashes: [],
  problems: [],
  removed: 0,
  how: new Set(),
  stages: {},
});

/** Adds a line to an event of the story. */
function take(e, l) {
  const d = l.data && typeof l.data === 'object' ? l.data : {};
  e.from = Math.min(e.from, l.t);
  e.to = Math.max(e.to, l.t);
  e.lines++;
  const k = l.stage || l.level;
  e.stages[k] = (e.stages[k] || 0) + 1;
  if (l.where && l.where !== 'storage') e.how.add(AUTO.test(l.where) || d.auto ? 'auto-save' : l.where);
  if (l.stage === 'request' && d.kind && d.status !== undefined) {
    e.asked++;
    if (isGoneStatus(d.status)) e.gone++;
    else if (isBusyStatus(d.status)) e.busy++;
    else if (d.status === 'error') e.failed++;
    else e.found++;
    e.down += Number(d.bytes) || 0;
  } else if (/^check done/.test(l.text)) {
    const m = /(\d+)\/(\d+) restorable/.exec(l.text);
    e.checks++;
    if (m) {
      e.left = +m[1];
      e.checked = +m[2];
    }
  } else if (l.stage === 'save' && /^part \d+ saved/.test(l.text)) e.savedParts++;
  else if (l.stage === 'compress' && d.changed && l.vod) {
    e.compressed += d.changed;
    e.freed += d.freedBytes || 0;
  } else if (l.stage === 'play' && d.result) {
    e.played++;
    if (d.sourceAfter) e.unmuted++;
    else e.muted++;
  } else if (l.stage === 'play' && d.given) e.played++;
  else if (l.stage === 'sleep') {
    if (d.to > d.from) e.naps = addSleep(e.naps, d);
  } else if (l.stage === 'storage' && d.removed) e.removed += d.parts || 0;
  if (l.stage === 'crash') e.crashes.push(l.text);
  else if (severity(l) === 'bad' && !l.fault && l.stage !== 'request') e.problems.push(l.text);
}

/** An event of the story in words. */
function sentence(e, name) {
  const did = [];
  if (e.checks)
    did.push(
      `${e.checks > 1 ? `checked ${e.checks} times, last ` : 'checked '}${some(e.checked, 'muted part')}: ${e.left ? `${e.left === e.checked ? 'all' : e.left} still on Twitch` : 'none left on Twitch'}`,
    );
  if (e.savedParts) did.push(`saved ${some(e.savedParts, 'part')} (${mb(e.down)} downloaded)`);
  if (e.compressed) did.push(`compressed ${some(e.compressed, 'part')}, ${mb(e.freed)} freed`);
  if (e.played)
    did.push(
      `played ${some(e.played, 'part')}${e.unmuted ? `, ${e.unmuted} of them unmuted` : ''}${e.muted ? `, ${e.muted} stayed muted` : ''}`,
    );
  if (e.removed) did.push(`removed ${some(e.removed, 'saved part')}`);
  if (!did.length && e.asked)
    did.push(`asked Twitch for ${some(e.asked, 'file')}: ${e.found} there, ${e.gone} deleted`);
  if (!did.length)
    did.push(e.stages.playlist || e.stages.answer ? 'read the playlists, nothing to do' : some(e.lines, 'line'));
  const bad = [];
  if (e.crashes.length) bad.push(some(e.crashes.length, 'crash', 'crashes'));
  if (e.busy) bad.push(`Twitch busy ${some(e.busy, 'time')}`);
  if (e.failed) bad.push(some(e.failed, 'network error'));
  if (e.problems.length) bad.push(some(e.problems.length, 'problem') + `, e.g. "${e.problems[0].slice(0, 120)}"`);
  return { text: `${name}: ${did.join('; ')}`, bad: bad.join('; ') };
}
/** Whether an event is worth telling. */
const worth = (e) =>
  e.savedParts ||
  e.compressed ||
  e.played ||
  e.crashes.length ||
  e.problems.length ||
  e.removed ||
  e.failed > 3 ||
  e.busy > 3;

/**
 * `lines`: any order, traces and log lines. `nameOf(vod)`: how a VOD is
 * called. `runs`: auto-save's runs. Gives [{ from, to, text, bad, vod, vods,
 * lines, filter }], oldest first; `filter` opens its lines (signals.js). The
 * background's routine (quiet events of no VOD) is left out. Still too many:
 * neighbours of the same kind are put together, the closest in time first.
 */
export function storyOf(lines, { nameOf = (v) => v, runs = [], wanted = WANTED } = {}) {
  const done = [],
    open = new Map();
  for (const l of lines.slice().sort((a, b) => a.t - b.t)) {
    if (l.stage === 'queue' || l.stage === 'buffer' || l.stage === 'lock') continue;
    const key = l.stage === 'sleep' ? '#sleep' : l.vod || (l.stage === 'crash' ? '#crash' : `#${l.where}`);
    let e = open.get(key);
    if (
      e &&
      (key === '#sleep' && l.data && l.data.from ? l.data.from : l.t) - e.to > (key === '#sleep' ? 36e5 : SILENCE_MS)
    ) {
      done.push(e);
      e = null;
    }
    if (!e) {
      e = empty(key, l);
      open.set(key, e);
    }
    take(e, l);
  }
  done.push(...open.values());
  let out = [];
  for (const e of done) {
    if (e.key === '#sleep') {
      if (!e.naps.length) continue;
      out.push({
        from: e.naps[0].from,
        to: e.to,
        text: `The computer slept ${span(e.naps.reduce((n, s) => n + s.to - s.from, 0))}${e.naps.length > 1 ? `, woken ${some(e.naps.length - 1, 'time')} for a moment` : ''}`,
        bad: '',
        lines: e.lines,
        quiet: false,
        filter: { stages: ['sleep'] },
      });
      continue;
    }
    const where = e.key.startsWith('#')
      ? {
          '#background': 'Background',
          '#page': 'Twitch page',
          '#player': 'Player',
          '#storage': 'Storage',
          '#crash': 'Crash',
        }[e.key] || e.key.slice(1)
      : nameOf(e.vod);
    const quiet = !worth(e);
    if (!e.vod && quiet) continue;
    const s = sentence(e, where);
    out.push({
      from: e.from,
      to: e.to,
      text: s.text,
      bad: s.bad,
      vod: e.vod,
      lines: e.lines,
      quiet,
      gone: e.checks && !e.left,
      e,
      filter: Object.assign(
        { since: e.from, until: e.to },
        e.vod
          ? { vod: e.vod }
          : { stages: Object.keys(e.stages).filter((k) => !['log', 'info', 'warn', 'error', 'debug'].includes(k)) },
      ),
    });
  }
  const idle = runs.filter((r) => isRun(r) && !(r.work && r.work.length) && !/^skipped/.test(r.result || ''));
  out.sort((a, b) => a.from - b.from);
  out = joinQuiet(out, 1);
  for (let i = 0; out.length > wanted && i < 400; i++) {
    let best = -1,
      gap = Infinity;
    for (let k = 1; k < out.length; k++) {
      const a = out[k - 1],
        b = out[k];
      if (!a.vod && !a.vods) continue;
      if ((b.vod || b.vods) && !a.bad === !b.bad && b.from - a.to < gap) {
        gap = b.from - a.to;
        best = k;
      }
    }
    if (best < 0) break;
    out.splice(best - 1, 2, joined([out[best - 1], out[best]]));
  }
  if (idle.length) {
    const first = Math.min(...idle.map((r) => r.at)),
      last = Math.max(...idle.map((r) => r.at));
    out.push({
      from: first,
      to: last,
      text: `Auto-save looked ${some(idle.length, 'time')} and found nothing to save`,
      bad: '',
      lines: 0,
      tab: 'runs',
    });
  }
  return out.map(({ e, ...x }) => x).sort((a, b) => a.from - b.from);
}

const SUMS = [
  'lines',
  'asked',
  'found',
  'gone',
  'busy',
  'failed',
  'savedParts',
  'down',
  'compressed',
  'freed',
  'played',
  'unmuted',
  'muted',
  'removed',
];
/** Events told together, as one. */
function joined(list) {
  const es = list.flatMap((x) => x.es || [x.e]),
    vods = [...new Set(es.map((e) => e.vod))],
    sum = Object.fromEntries(SUMS.map((k) => [k, es.reduce((n, e) => n + e[k], 0)]));
  const checks = es.filter((e) => e.checks),
    none = checks.filter((e) => !e.left).length,
    did = [];
  if (checks.length)
    did.push(
      `checked${none === checks.length ? ', nothing left on Twitch' : none ? `, nothing left on Twitch for ${none}` : ', sound still there'}`,
    );
  if (sum.savedParts) did.push(`${some(sum.savedParts, 'part')} saved (${mb(sum.down)} downloaded)`);
  if (sum.compressed) did.push(`${some(sum.compressed, 'part')} compressed, ${mb(sum.freed)} freed`);
  if (sum.played) did.push(`${some(sum.played, 'part')} played`);
  if (!did.length) did.push('read, nothing to do');
  const bad = list.map((x) => x.bad).filter(Boolean);
  return {
    from: Math.min(...list.map((x) => x.from)),
    to: Math.max(...list.map((x) => x.to)),
    text: `${some(vods.length, 'VOD')}: ${did.join('; ')}`,
    bad: bad.length > 2 ? `${bad[0]}; and ${bad.length - 1} more` : bad.join('; '),
    vods,
    es,
    lines: sum.lines,
    filter: { since: Math.min(...list.map((x) => x.from)), until: Math.max(...list.map((x) => x.to)) },
  };
}
/** Joins the quiet events that follow each other. */
function joinQuiet(list) {
  const out = [];
  let run = [];
  const end = () => {
    if (run.length) out.push(run.length > 1 ? Object.assign(joined(run), { quiet: true }) : run[0]);
    run = [];
  };
  for (const x of list) {
    if (x.quiet && x.vod) run.push(x);
    else {
      end();
      out.push(x);
    }
  }
  end();
  return out;
}
