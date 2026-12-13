// Dev page: the Auto-save runs tab. Each run: its whole timeline (what it
// was doing when), then one bar per VOD, all starting at the left so they
// compare, then in one line the VODs Twitch had nothing left of. A run still
// going shows what it's at, from the live status (dev.js poll).
import { runsOf, sleepsOf } from '../src/dev/findings.js';
import { asleepMs, sleepsIn } from '../src/dev/sleep.js';
import { el, link, muted, num, size, span, table, when } from './dev-ui.js';

const PHASES = [['other', 'Opening the VOD'], ['check', 'Checking'], ['save', 'Saving'], ['compress', 'Compressing']];
const NAME = Object.fromEntries(PHASES);
const GAP = 50 * 6e4;
const plural = (n, what) => `${num(n)} ${what}${n === 1 ? '' : 's'}`;

// A VOD's phases, one after the other from its start (and its compression,
// done after the whole run): [kind, start, ms].
// Their length is the time awake with workOf.
function phasesOf(p) {
  const out = [];
  let at = p.start;
  for (const [k, ms] of [['other', Math.max(0, p.ms - p.check - p.save - p.compress)], ['check', p.check], ['save', p.save], ['compress', p.compress]]) if (ms > 0) { out.push([k, at, ms]); at += ms; }
  if (p.after) out.push(['compress', p.after.start, p.after.ms]);
  return out;
}

const workOf = (p, sleeps) => phasesOf(p).map(([k, at, ms]) => [k, at, ms - asleepMs(sleeps, at, at + ms)]);

// What the open Twitch tabs say about run `r` now: the VODs it's at, and
// the compression after it.
function liveOf(app, r) {
  const tabs = (app.d.live && app.live && Date.now() - app.live.at < 20000 && app.live.tabs) || [];
  const done = new Set(r.phases.map((p) => p.vod));
  const jobs = new Map();
  if (!r.finishedAt) for (const t of tabs) for (const j of t.jobs) if (j.auto && j.run === r.id && !done.has(j.vod)) jobs.set(j.vod, j);
  return { jobs: [...jobs.values()], compress: r.finishedAt && !r.compressedAt ? (tabs.find((t) => t.compress) || {}).compress : null };
}

export function runsTab(app) {
  const box = el('div');
  const open = new Set(); // folded parts the reader opened: kept when it's drawn again
  let routine = false;
  const draw = () => {
    const runs = runsOf(app.d).reverse(), sleeps = sleepsOf(app.d);
    const idle = (r) => r.isRun && !r.phases.length && !(r.work && r.work.length) && !(r.gap > GAP) && !/skipped|error|^saving/.test(r.result || '');
    const idles = runs.filter(idle).length;
    const toggle = el('input', { type: 'checkbox' });
    toggle.checked = routine;
    toggle.addEventListener('change', () => { routine = toggle.checked; draw(); });
    const shown = runs.filter((r) => routine || !idle(r));
    const newest = runs.find((r) => r.isRun && r.finishedAt); // (the compression going on now is after this one)
    box.replaceChildren(
      el('div', { class: 'filters' }, idles ? el('label', null, toggle, ` Show also ${plural(idles, 'run')} with nothing to do`) : null, el('span', { class: 'grow' }), el('span', { class: 'legend' }, PHASES.concat(sleeps.length ? [['sleep', 'Computer asleep']] : []).map(([k, t]) => el('span', null, el('i', { class: `sw ${k}` }), t)))),
      shown.length ? el('div', { id: 'runs' }, shown.map((r) => (r.isRun ? run(app, r, open, r === newest, sleeps) : el('div', { class: 'marker' }, el('span', { class: 't' }, when(r.at)), ` ${r.kind}${r.reason ? `: ${r.reason}` : ''}`)))) : muted('No auto-save run recorded yet.'));
  };
  draw();
  return { el: box, refresh: draw, live: true };
}

function fold(open, key, title, ...body) {
  const d = el('details', { class: 'fold' }, el('summary', null, title), ...body);
  d.open = open.has(key);
  d.addEventListener('toggle', () => { if (d.open) open.add(key); else open.delete(key); });
  return d;
}

function run(app, r, open, newest, allSleeps) {
  const { jobs, compress } = liveOf(app, r);
  const now = Date.now();
  const left = r.work ? r.work.length - r.phases.length : 0;
  const saving = left > 0 && !r.finishedAt && !r.closedAt && app.d.live && now - r.at < 60 * 6e4;
  const squeezing = newest ? compress : null;
  const going = saving || !!squeezing;
  const end = going ? now : r.end;
  const sleeps = sleepsIn(allSleeps, r.at, end), asleep = asleepMs(sleeps, r.at, end), awake = end - r.at - asleep;
  const saved = r.phases.filter((p) => p.ok && p.restorable), failed = r.phases.filter((p) => !p.ok), gone = r.phases.filter((p) => p.ok && p.muted && !p.restorable), none = r.phases.filter((p) => p.ok && !p.muted);
  const parts = saved.reduce((n, p) => n + (p.saved || 0), 0);
  const sum = [
    parts ? `${plural(parts, 'part')} of ${plural(saved.length, 'VOD')} saved` : '', failed.length ? el('span', { class: 'bad' }, `${num(failed.length)} failed`) : '',
    gone.length ? `${num(gone.length)} all deleted` : '', none.length ? `${num(none.length)} with nothing muted` : '', saving && left > jobs.length ? `${num(left - jobs.length)} waiting` : '',
  ].filter(Boolean);
  const facts = [r.kind === 'alarm' ? 'every 20 min' : r.kind, r.ms != null ? `chosen in ${span(r.ms)}` : '', r.ver ? `version ${r.ver}` : ''].filter(Boolean).join(' · ');
  const longest = Math.max(1, ...saved.concat(failed).map((p) => workOf(p, sleeps).reduce((n, [, , ms]) => n + ms, 0)));
  return el('div', { class: 'run' + (r.gap > GAP ? ' aftergap' : '') },
    r.gap > GAP ? el('div', { class: 'gap' }, `Nothing ran for ${span(r.gap)} before this, from ${when(r.at - r.gap)}${(r.inGap || []).length ? ` (meanwhile: ${r.inGap.map((x) => `${x.kind} ${when(x.at)}`).join(', ')})` : r.gapAsleep > r.gap / 2 ? `: the computer was asleep for ${span(r.gapAsleep)} of it` : ': computer asleep or off, or the browser closed'}`) : null,
    el('div', { class: 'run-head' }, el('b', null, when(r.at)), el('b', null, r.work && r.work.length ? plural(r.work.length, 'VOD') : r.result || (r.closedAt ? 'stopped' : 'started')),
      el('span', { class: 'run-sum' }, sum.map((x, i) => [i ? ' · ' : '', x])), el('span', { class: 'grow' }), el('span', { class: 'muted' }, facts),
      r.phases.length || r.finishedAt || going ? el('b', { class: going ? 'going' : null }, saving ? `running, ${long(awake)}` : squeezing ? `compressing, ${long(awake)}` : `took ${long(awake)}`) : null,
      asleep ? el('span', { class: 'muted' }, `+ ${long(asleep)} asleep`) : null),
    r.closedAt && !r.finishedAt ? el('div', { class: 'gap' }, `Its Twitch tab was closed at ${when(r.closedAt)}: the rest is tried again in the next run.`) : null,
    r.phases.length || going ? timeline(app, r, end, jobs, squeezing, sleeps) : null,
    saved.length || failed.length || jobs.length ? el('div', { class: 'gantt' },
      jobs.map((j) => nowRow(app, j)),
      failed.concat(saved).map((p) => vodRow(app, r, p, longest, squeezing, sleeps))) : null,
    gone.length ? fold(open, `${r.id || r.at} gone`, `${plural(gone.length, 'VOD')} with nothing left on Twitch`, el('div', { class: 'gone-list' }, gone.map((p) => el('span', null, link(p.channel || p.vodId || 'VOD', () => app.openVod(p.vod), p.title), el('span', { class: 'muted' }, ` ${plural(p.muted, 'part')}, ${span(p.ms)}`))))) : null,
    r.settings || r.selection ? fold(open, `${r.id || r.at} why`, [r.selection ? `Why each of ${r.selection.length} recent VODs was taken or left` : '', r.settings ? 'settings used' : ''].filter(Boolean).join(', '),
      r.selection ? table([['Channel', (x) => x.channel], ['VOD', (x) => x.vodId], ['Ended', (x) => (x.live ? 'live' : when(Date.parse(x.endedAt)))], ['Muted', (x) => (x.muted == null ? '?' : `${x.muted} s`), 'num'], ['Decision', (x) => (/^to save/.test(x.why) ? el('b', null, x.why) : x.why)]], r.selection.slice().sort((a, b) => /^to save/.test(b.why) - /^to save/.test(a.why))) : null,
      r.settings ? el('pre', null, JSON.stringify(r.settings, null, 1)) : null) : null);
}

// 90000 -> "1:30"
const clock = (ms) => { const s = Math.round(ms / 1000), two = (n) => String(n).padStart(2, '0'); return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`; };
const long = (ms) => (ms < 60e3 ? span(ms) : clock(ms));
// The whole run on one line (two where it worked on two VODs at once).
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200].map((s) => s * 1000);
function timeline(app, r, end, jobs, squeezing, sleeps) {
  const start = Math.min(r.at, ...r.phases.map((p) => p.start)), total = Math.max(1, end - start);
  const x = (ms) => `${((100 * ms) / total).toFixed(3)}%`;
  const bar = (k, at, ms, title, vod, cls = '') => el('i', { class: `sw ${k} ${cls}`, style: `left:${x(at - start)};width:${x(ms)}`, title, onclick: vod ? () => app.openVod(vod) : null });
  const lanes = [];
  const place = (from, to) => { let i = lanes.findIndex((l) => l.to <= from + 50); if (i < 0) i = lanes.push({ to: 0, bars: [] }) - 1; lanes[i].to = to; return lanes[i].bars; };
  // In the order they happened, so a line is only added for what really ran at the same time.
  for (const p of r.phases.slice().sort((a, b) => a.start - b.start)) {
    const during = phasesOf(p).filter(([, at]) => !p.after || at !== p.after.start), bars = place(p.start, p.t);
    for (const [k, at, ms] of during) bars.push(bar(k, at, ms, `${p.channel || p.vodId}: ${NAME[k].toLowerCase()}, ${span(ms - asleepMs(sleeps, at, at + ms))}`, p.vod));
  }
  // What it's at now: from the end of the last VOD of that line.
  for (const j of jobs) { const from = Math.max(r.at + (r.ms || 0), ...lanes.slice(0, 1).map((l) => l.to)); place(from, end).push(bar(j.room ? 'compress' : j.checked < j.muted && !j.finished ? 'check' : 'save', from, Math.max(0, end - from), `${j.channel || 'VOD'}: ${doing(j)}`, j.vod, 'now')); }
  const after = r.phases.filter((p) => p.after).sort((a, b) => a.after.start - b.after.start);
  if (after.length) for (const p of after) place(p.after.start, p.after.start + p.after.ms).push(bar('compress', p.after.start, p.after.ms, `${p.channel || p.vodId}: compressing, ${span(p.after.ms - asleepMs(sleeps, p.after.start, p.after.start + p.after.ms))}, ${size(p.after.freed)} freed`, p.vod));
  else if (r.compressedAt - r.finishedAt > 1000) place(r.finishedAt, r.compressedAt).push(bar('compress', r.finishedAt, r.compressedAt - r.finishedAt, `Compressing: ${span(r.compressedAt - r.finishedAt)}`));
  if (squeezing) { const from = Math.max(r.finishedAt, ...after.map((p) => p.after.start + p.after.ms)); place(from, end).push(bar('compress', from, Math.max(0, end - from), squeezed(squeezing), null, 'now')); }
  // Over everything: nothing was done meanwhile.
  for (const l of lanes) for (const s of sleeps) l.bars.push(bar('sleep', s.from, s.to - s.from, `Computer asleep, ${span(s.to - s.from)}, from ${when(s.from)}`));
  const step = STEPS.find((s) => total / s <= 8) || total;
  const ticks = [];
  for (let t = 0; t <= total * 0.96; t += step) ticks.push(el('span', { style: `left:${x(t)}` }, t ? clock(t) : when(start)));
  return el('div', { class: 'whole' }, lanes.map((l) => el('div', { class: 'track' }, l.bars)), el('div', { class: 'ticks' }, ticks));
}

const doing = (j) => (j.room ? `storage nearly full: first compressing ${num(j.room.done)} of ${num(j.room.total)} older parts` : j.compressing ? `compressing ${num(j.compressDone)} of ${num(j.compressTotal)}` : j.checked < j.muted && !j.finished ? `checking ${num(j.checked)} of ${num(j.muted)}` : `saving ${num(j.saved)} of ${num(j.restorable)}`);
export const squeezed = (c) => `compressing ${num(c.done)} of ${plural(c.total, 'part')}${c.vods > 1 ? `, ${plural(c.vods, 'VOD')}` : ''}`;
const bar = (k, done, of) => el('span', { class: 'lane' }, el('i', { class: `sw ${k} now`, style: `width:${of ? (100 * done) / of : 0}%` }));
const name = (app, key, channel, title) => el('span', { class: 'who' }, link(channel || 'VOD', () => app.openVod(key), title), title ? el('span', { class: 'muted', title }, title) : null);

function nowRow(app, j) {
  const checking = j.checked < j.muted && !j.finished;
  return [name(app, j.vod, j.channel, j.title), j.room ? bar('compress', j.room.done, j.room.total) : j.compressing ? bar('compress', j.compressDone, j.compressTotal) : checking ? bar('check', j.checked, j.muted) : bar('save', j.saved, j.restorable),
    el('span', { class: 'going' }, doing(j)), el('span', { class: 'num' }, 'now')];
}
function vodRow(app, r, p, longest, squeezing, sleeps) {
  const info = (r.vods || []).find((v) => String(v.vodId) === String(p.vodId)) || {};
  const phases = workOf(p, sleeps), ms = phases.reduce((n, [, , x]) => n + x, 0);
  const at = squeezing && !p.after && squeezing.vod === p.vod;
  const what = !p.ok ? el('span', { class: 'bad' }, `failed: ${p.error}`) : el('span', null, p.saved < p.restorable ? el('b', { class: 'warn' }, `${num(p.saved)} of ${plural(p.restorable, 'part')}`) : plural(p.saved, 'part'),
    info.bytes ? ` · ${size(info.bytes)}${p.after && p.after.freed ? ` → ${size(info.bytes - p.after.freed)}` : ''}` : '', p.muted > p.restorable ? el('span', { class: 'muted' }, ` · ${num(p.muted - p.restorable)} deleted`) : '',
    at ? el('span', { class: 'going' }, ` · compressing ${num(squeezing.vodDone)} of ${num(squeezing.vodTotal)}`) : '');
  return [name(app, p.vod, p.channel || p.vodId, p.title),
    at ? bar('compress', squeezing.vodDone, squeezing.vodTotal) : el('span', { class: 'lane' }, phases.map(([k, , x]) => el('i', { class: `sw ${k}`, style: `width:${(100 * x) / longest}%`, title: `${NAME[k]}: ${span(x)}` }))),
    what, el('span', { class: 'num' }, span(ms))];
}
