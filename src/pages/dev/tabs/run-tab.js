// Dev page: one auto-save run. What it did when (saving and compressing on a
// scale each, sleep cut out), its VODs, its requests, where a part's time
// went, how compressing ended, and why each VOD was taken or left.
import { COMPRESS, runsOf, sleepsOf } from '../../../dev/analysis/findings/runs.js';
import { compressPace } from '../../../dev/analysis/contexts.js';
import { percentile, bucketOf } from '../../../dev/analysis/aggregate.js';
import { lengthsOf } from '../../../dev/analysis/awake.js';
import { partSteps, requestBars } from '../../../dev/analysis/perf.js';
import { folderInfo, severity } from '../../../dev/analysis/signals.js';
import { asleepMs, sleepsIn } from '../../../dev/analysis/sleep.js';
import { lanes, ranked, since, sinceTicks } from '../kit/charts.js';
import { lineChart } from '../kit/graphs.js';
import { noteOn } from '../data/notes.js';
import { runReport } from '../../../dev/analysis/report.js';
import { unusual } from '../../../dev/analysis/failures.js';
import { compressBadge, decisionTable, doing, runFacts, runKey, runProblems, squeezed, startedBy } from './runs-tab.js';
import {
  badge,
  bars,
  card,
  copy,
  el,
  fill,
  fold,
  hms,
  legend,
  link,
  long,
  muted,
  num,
  plural,
  qualityName,
  select,
  size,
  span,
  table,
  when,
} from '../kit/dev-ui.js';

const KINDS = { other: 'Opening the VOD', check: 'Checking', save: 'Saving', compress: 'Compressing' };
const CLS = { check: 'check', save: 'save dashed' };
const LIMIT = 30000,
  WATERFALL = 150;

/** - requests: read once, not at every redraw */
export function runPage(app, key) {
  const box = el('div', { id: 'runPage' }),
    open = new Set();
  const later = el('div'),
    odd = el('div', { id: 'unusual' });
  const all = () => runsOf(app.d);
  const draw = () => {
    const runs = all().filter((r) => r.isRun),
      i = runs.findIndex((r) => runKey(r) === String(key)),
      r = runs[i];
    const nav = el(
      'div',
      { class: 'row-actions' },
      link('← All runs', () => app.go('runs')),
    );
    if (!r) {
      fill(box, nav, muted("This run isn't in this log any more."));
      return;
    }
    const f = runFacts(r, app),
      c = f.compression,
      worked = runs.filter((x) => x.phases.length || x === r),
      at = worked.indexOf(r);
    nav.append(
      el('span', { class: 'grow' }),
      at > 0 ? link('Earlier run', () => app.openRun(runKey(worked[at - 1]))) : '',
      at < worked.length - 1 ? link('Later run', () => app.openRun(runKey(worked[at + 1]))) : '',
    );
    const problems = runProblems(r, f),
      others = worked
        .filter((x) => x !== r)
        .slice(-60)
        .reverse();
    if (others.length) {
      const other = select(
        { 'aria-label': 'Compare with another run' },
        [['', 'Compare with…'], ...others.map((x) => [runKey(x), `${when(x.at)}, ${startedBy(x)}`])],
        '',
      );
      other.addEventListener('change', () => {
        const b = others.find((x) => runKey(x) === other.value);
        if (b)
          app.go(
            'rundiff',
            [r, b]
              .sort((x, y) => x.at - y.at)
              .map(runKey)
              .join(' '),
          );
      });
      nav.append(other);
    }
    fill(
      box,
      nav,
      el(
        'div',
        { class: 'detail-head' },
        el('h2', null, `Run of ${when(r.at)}`),
        f.saving ? badge('Saving now', 'good') : null,
        problems.map(([t, k]) => badge(t, k)),
        el('span', { class: 'grow' }),
        r.id ? link('Its traces', () => app.go('trace', { run: r.id })) : null,
      ),
      el(
        'div',
        { class: 'row-actions' },
        link('Copy for a bug report', async (e) => {
          const b = e.target,
            got = r.id ? (await app.d.query({ run: r.id, problems: true, limit: 40 })).lines : [];
          copy(b, runReport(app.d, r, got));
        }),
        link('Export only this run', () =>
          app.exportOnly({
            from: r.at - 5000,
            to: Math.max(r.end || 0, r.compressedAt || 0, r.finishedAt || 0, r.at) + 5000,
            title: `The run of ${when(r.at)}`,
          }),
        ),
        noteOn(app, { kind: 'run', run: key, t: r.at, title: `Run of ${when(r.at)}` }),
      ),
      el(
        'section',
        { class: 'cards' },
        card('Started by', startedBy(r), `chose its VODs in ${span(r.choseMs ?? r.ms)}`),
        card('Saved', plural(f.parts, 'part'), `of ${plural(f.withSound.length, 'VOD')} with sound left`),
        card(
          'Saving took',
          f.saveMs === null ? '–' : long(f.saveMs),
          r.finishedAt ? `over at ${when(r.finishedAt)}` : '',
        ),
        card(
          'Compressing',
          c ? COMPRESS[c.kind] : '–',
          c && c.ms !== null && c.kind !== 'none' ? `${long(c.ms)}${c.freed ? `, ${size(c.freed)} freed` : ''}` : '',
          c && { timeout: 'bad', failed: 'bad' }[c.kind],
        ),
        card(
          'Worked in',
          r.tab ? (r.tab.own ? 'Its own tab' : 'A tab of yours') : 'Not recorded',
          r.tab ? (r.tab.own ? 'two VODs at once' : 'one VOD at a time') : '',
        ),
        r.asleep ? card('Computer asleep', span(r.asleep), 'cut out of the times above') : null,
        card('Version', r.ver || '?'),
      ),
      c && c.kind === 'timeout'
        ? el(
            'div',
            { class: 'notice danger' },
            `Compressing gave no answer, and the page stopped waiting after 30 min.${c.inferred ? " (Worked out from its length: this version didn't record it.)" : ''} The saved sound is safe, only bigger. `,
            link('See where compressing stood', () => app.go('compression')),
          )
        : '',
      c && c.kind === 'failed'
        ? el('div', { class: 'notice danger' }, `Compressing failed: ${c.error || 'no reason given'}`)
        : '',
      r.phases.length || f.live.jobs.length ? [el('h2', null, 'Saving'), savingChart(app, r, f)] : '',
      compressChart(app, r, f),
      r.phases.length ? [el('h2', null, 'VODs'), vodTable(app, r)] : '',
      later,
      odd,
      r.selection
        ? fold(
            open,
            'why',
            `Why each of ${plural(r.selection.length, 'recent VOD')} was taken or left`,
            decisionTable(app, r.selection),
          )
        : '',
      fold(
        open,
        'raw',
        'As recorded',
        el('pre', null, JSON.stringify(app.d.runs.find((x) => runKey(x) === String(key)) || {}, null, 1)),
      ),
    );
  };
  draw();
  const r = all().find((x) => runKey(x) === String(key));
  if (r && r.id && r.phases.length) {
    requests(app, r, later, open);
    whatIsUnusual(app, r, all(), odd);
  }
  return { el: box, refresh: draw, live: true };
}

/**
 * Its lines against those of the other runs that had sound to save too. If it
 * fails, the rest of the page stands without it.
 */
async function whatIsUnusual(app, r, runs, out) {
  const saved = (x) => x.phases.some((p) => p.saved > 0),
    others = runs.filter((x) => x.id && x !== r && x.isRun && x.phases.length && saved(x) === saved(r)).slice(-12);
  if (others.length < 4) return;
  try {
    const read = async (x) => (await app.d.query({ run: x.id, limit: 8000, data: false })).lines,
      mine = await read(r),
      theirs = [];
    for (const x of others) theirs.push(await read(x));
    const u = unusual(
        mine,
        theirs.filter((l) => l.length),
      ),
      cols = (seen) => [
        ['', (x) => x.stage],
        ['Line', (x) => x.text, 'title'],
        ['Seen in', (x) => seen(x)],
      ];
    if (!u.of) return;
    fill(
      out,
      el('h2', null, 'Anything unusual?'),
      muted(
        `Against ${plural(u.of, 'other run')} that ${saved(r) ? 'saved sound too' : 'had nothing to save either'}. Numbers and names don't count.`,
      ),
      u.rare.length
        ? [
            el('h3', null, 'Only here, or almost'),
            table(
              cols((x) => `${num(x.seen)} of ${u.of}`),
              u.rare.slice(0, 30),
              { onrow: (x) => app.go('moment', String(x.l.t)) },
            ),
          ]
        : '',
      u.missing.length
        ? [
            el('h3', null, 'Usually there, not here'),
            table(
              cols((x) => `${num(x.seen)} of ${u.of}`),
              u.missing.slice(0, 20),
            ),
          ]
        : '',
      !u.rare.length && !u.missing.length ? el('p', null, badge('No', 'good'), ' It did what the others did.') : '',
    );
  } catch (e) {}
}

/** Time without the sleeps: a run that was asleep for an hour isn't an hour long. */
const awake = (sleeps, from) => (t) => t - from - asleepMs(sleeps, from, t);

/** The day of a VOD's stream (a channel often has several VODs in one run). */
const day = (p) => {
  const t = folderInfo(p.vod).streamedAt;
  return t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';
};

/**
 * Where saving's time went: a bar a VOD, longest first, cut into opening,
 * checking and saving. The short ones and those with nothing left are added
 * up in a row each, until asked for.
 */
const SHOWN = 12,
  allShown = new Set();
/** A run's parts saved over time. */
function savingChart(app, r, f) {
  const key = runKey(r),
    box = el('div'),
    name = (p) => p.channel || p.vodId || 'VOD';
  const row = (p) => {
    const l = lengthsOf(p),
      ms = {
        other: Math.max(0, l.ms - l.check - l.save - l.compress),
        check: l.check,
        save: l.save,
        compress: l.compress,
      };
    return {
      label: link(name(p), () => app.openVod(p.vod), p.title),
      sub: day(p),
      ms: l.ms,
      saved: p.saved || 0,
      onclick: () => app.openVod(p.vod),
      parts: Object.entries(ms).map(([k, v]) => ({
        cls: k,
        ms: v,
        tip: `${name(p)} (${day(p)}): ${KINDS[k].toLowerCase()}, ${span(v)}`,
      })),
      value: !p.ok
        ? [el('b', null, span(l.ms)), ' · ', el('span', { class: 'bad' }, `failed: ${p.error || 'no reason given'}`)]
        : [el('b', null, span(l.ms)), ` · ${p.saved ? plural(p.saved, 'part') : 'nothing left'}`],
    };
  };
  const longest = (a, b) => b.ms - a.ms,
    did = r.phases
      .filter((p) => !p.ok || p.saved > 0)
      .map(row)
      .sort(longest),
    idle = r.phases
      .filter((p) => p.ok && !p.saved)
      .map(row)
      .sort(longest);
  const group = (list, text, what) => {
    const sum = (k) => list.reduce((n, x) => n + x.parts.find((y) => y.cls === k).ms, 0),
      ms = list.reduce((n, x) => n + x.ms, 0);
    return {
      cls: 'group',
      label: link(
        `${text} ▸`,
        () => {
          allShown.add(key);
          draw();
        },
        `Show each of them. Added up: ${Object.keys(KINDS)
          .filter((k) => sum(k))
          .map((k) => `${KINDS[k].toLowerCase()} ${span(sum(k))}`)
          .join(', ')}`,
      ),
      ms: 0,
      parts: [],
      value: [el('b', null, `${span(ms)} in all`), ` · ${what}`],
    };
  };
  const last = Math.max(r.at + (r.ms || 0), ...r.phases.map((p) => p.t)),
    live = f.live.jobs.map((j) => {
      const ms = Math.max(0, f.savedTo - last);
      return {
        label: link(name(j), () => app.openVod(j.vod), j.title),
        sub: day(j),
        ms,
        parts: [{ cls: `${j.checked < j.muted && !j.finished ? 'check' : 'save'} now`, ms, tip: doing(j) }],
        value: [el('b', null, 'now'), ` · ${doing(j)}`],
      };
    });
  const draw = () => {
    const all = allShown.has(key),
      more = did.slice(SHOWN),
      rows = [...live, ...(all ? did : did.slice(0, SHOWN))];
    if (!all && more.length)
      rows.push(
        group(
          more,
          `${plural(more.length, 'other VOD')} that saved`,
          plural(
            more.reduce((n, x) => n + x.saved, 0),
            'part',
          ),
        ),
      );
    if (all) rows.push(...idle);
    else if (idle.length)
      rows.push(group(idle, `${plural(idle.length, 'VOD')} with nothing left`, 'all deleted, or not muted'));
    fill(
      box,
      legend(Object.entries(KINDS).filter(([k]) => r.phases.some((p) => lengthsOf(p)[k === 'other' ? 'ms' : k] > 0))),
      ranked(rows, { most: Math.max(1, ...rows.map((x) => x.ms)), label: 'Time spent on each VOD, longest first' }),
      all && (more.length || idle.length)
        ? link('Show fewer', () => {
            allShown.delete(key);
            draw();
          })
        : null,
    );
  };
  draw();
  const parts = r.phases.reduce((n, p) => n + (p.saved || 0), 0),
    two = r.tab && r.tab.own;
  return el(
    'div',
    null,
    muted(
      `${num(parts)} parts from ${plural(r.phases.filter((p) => p.saved > 0).length, 'VOD')} in ${span(f.saveMs ?? 0)}. Each VOD's time, longest first.${two ? ' The tab saves two VODs at once: these add up to more than the run.' : ''}`,
    ),
    box,
  );
}

const TROUBLE = {
  restart: 'the encoder was started again',
  failed: 'a part was left lossless',
  gaveUp: 'compressing was given up until the next run',
};
/**
 * Parts compressed since compressing began: steady, it climbs straight; a
 * flat stretch is the encoder stuck. Drawn from the time of each part, read
 * once from the log (until then, and in older logs, each VOD climbs straight).
 */
const paces = new Map(),
  paceBoxes = new Map();
/** A run's parts compressed over time. */
function compressChart(app, r, f) {
  const c = f.compression,
    now = f.live.compress;
  if (!c || c.kind === 'none') return '';
  const key = runKey(r),
    from = r.finishedAt,
    after = r.phases.filter((p) => p.after).sort((a, b) => a.after.start - b.after.start);
  const to =
    r.compressedAt || (c.kind === 'running' ? Date.now() : Math.max(from + 1000, ...after.map((p) => p.after.end)));
  const head = el(
    'div',
    { class: 'detail-head spaced' },
    el('h2', null, 'Compressing'),
    compressBadge(c),
    now ? el('span', { class: 'going' }, squeezed(now)) : null,
    c.more ? el('span', { class: 'muted' }, 'Another run was still compressing in the same tab.') : null,
  );
  if (!after.length) return [head, muted('No VOD was recorded as compressed after this run.')];
  const box = el('div');
  paceBoxes.set(key, box);
  drawPace(app, r, f, box, { from, to, after, c });
  if (!paces.has(key) && r.id && c.kind !== 'running') {
    paces.set(key, null);
    app.d
      .query({ stages: ['compress'], since: from - 6e4, until: to + 6e4, limit: 20000 })
      .then(
        (g) => compressPace(g.lines),
        () => [],
      )
      .then((list) => {
        paces.set(key, list);
        drawPace(app, r, f, paceBoxes.get(key), { from, to, after, c });
      });
  }
  return [head, box];
}
/**
 * - Parts done by each moment (awake ms since `from`).
 * - Stuck: no part done for a long while (well over the usual time between
 *   two).
 */
function drawPace(app, r, f, box, { from, to, after, c }) {
  const x = awake(f.sleeps, from),
    end = Math.max(1, x(to)),
    name = (p) => `${p.channel || p.vodId} ${day(p)}`;
  const mine = new Map(after.map((p) => [p.vod, p])),
    got = (paces.get(runKey(r)) || []).filter((p) => mine.has(p.vod) && p.t >= from - 1000 && p.t <= to + 5000);
  const parts = after.reduce((n, p) => n + (p.after.changed || 0), 0),
    exact = got.length >= parts / 2;
  let at;
  const done = exact ? got.map((p) => ({ t: x(p.t), n: p.parts || 1, p })).sort((a, b) => a.t - b.t) : [];
  if (exact) {
    const sums = [];
    let n = 0;
    for (const d of done) sums.push((n += d.n));
    at = (t) => {
      let lo = 0,
        hi = done.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (done[m].t <= t) lo = m + 1;
        else hi = m;
      }
      return lo ? sums[lo - 1] : 0;
    };
  } else
    at = (t) =>
      after.reduce((n, p) => {
        const a = x(p.after.start),
          b = x(p.after.end),
          k = p.after.changed || 0;
        return n + (t >= b ? k : t > a ? (k * (t - a)) / Math.max(1, b - a) : 0);
      }, 0);
  const N = 300,
    points = Array.from({ length: N + 1 }, (_, i) => {
      const t = (end * i) / N,
        y = at(t);
      return { x: t, y, tip: `${since(t)} in: ${num(y)} of ${num(parts)} parts compressed` };
    });
  const gaps = done
      .slice(1)
      .map((d, i) => d.t - done[i].t)
      .sort((a, b) => a - b),
    usual = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0,
    stalls = [];
  for (let i = 1; i < done.length; i++) {
    const gap = done[i].t - done[i - 1].t;
    if (gap >= Math.max(20000, 50 * usual)) stalls.push({ from: done[i - 1].t, to: done[i].t, p: done[i].p });
  }
  const lastDone = exact && done.length ? done[done.length - 1].t : x(Math.max(...after.map((p) => p.after.end)));
  if (c.kind === 'timeout' || (c.kind === 'running' && end - lastDone >= 20000))
    stalls.push({ from: lastDone, to: end, open: true });
  const stuckTip = (s) =>
    s.open
      ? `Nothing was done from here: ${span(s.to - s.from)}`
      : `No part was done for ${span(s.to - s.from)}: part ${s.p.num} of ${name(mine.get(s.p.vod))}`;
  const trouble = (app.d.stats || [])
    .flatMap((s) => (s.restarts || []).map((t) => Object.assign({ vod: s.vod }, t)))
    .filter((t) => t.t >= from && t.t <= to + 1000);
  const big = after
    .filter((p) => (p.after.changed || 0) >= parts / 10)
    .sort((a, b) => b.after.changed - a.after.changed)
    .slice(0, 5);
  const ends = (p) => {
    const own = done.filter((d) => d.p.vod === p.vod);
    return own.length ? own[own.length - 1].t : x(p.after.end);
  };
  const extra = [
    {
      cls: 'compress',
      dots: true,
      points: big.map((p) => ({
        x: ends(p),
        y: at(ends(p)),
        label: name(p),
        tip: `${name(p)}: ${plural(p.after.changed || 0, 'part')} in ${span(p.after.ms)}, ${size(p.after.freed)} freed. Click to open it`,
        onclick: () => app.openVod(p.vod),
      })),
    },
    {
      cls: 'badbar',
      dots: true,
      points: trouble.map((t) => ({
        x: x(t.t),
        y: at(x(t.t)),
        tip: `${when(t.t)}${mine.has(t.vod) ? `, ${name(mine.get(t.vod))}` : ''}: ${TROUBLE[t.kind] || t.kind}${t.num != null ? `, part ${t.num}` : ''}${t.why ? ` (${t.why})` : ''}`,
      })),
    },
  ];
  const marks = stalls
    .map((s) => ({ from: s.from, to: s.to, kind: 'stall', tip: stuckTip(s), text: `stuck ${span(s.to - s.from)}` }))
    .concat(
      sleepsIn(f.sleeps, from, to).map((s) => {
        const t = x(Math.max(from, s.from));
        return {
          from: t,
          to: t,
          kind: 'start',
          tip: `The computer slept here for ${span(s.to - s.from)}, from ${when(s.from)}`,
        };
      }),
    );
  const restarts = trouble.filter((t) => t.kind === 'restart').length,
    lossless = trouble.filter((t) => t.kind === 'failed').length,
    stuck = stalls.reduce((n, s) => n + s.to - s.from, 0);
  fill(
    box,
    el(
      'p',
      { class: 'muted' },
      `${num(parts)} parts from ${plural(after.length, 'VOD')}, one after the other, in ${span(end)} (${(parts / Math.max(1, end / 1000)).toFixed(1)} a second)${c.freed ? `, ${size(c.freed)} freed` : ''}.`,
      stalls.length
        ? [
            ' ',
            el(
              'span',
              { class: 'bad' },
              `Stuck ${stalls.length > 1 ? `${stalls.length} times, ${span(stuck)} in all` : `for ${span(stuck)}`}`,
            ),
            ' (the red band).',
          ]
        : '',
      restarts || lossless
        ? ` Red dots: ${[restarts ? plural(restarts, 'encoder restart') : '', lossless ? `${plural(lossless, 'part')} left lossless` : ''].filter(Boolean).join(', ')}.`
        : '',
    ),
    lineChart([{ cls: 'compress', name: 'Parts compressed', points, dots: false }], {
      x: { from: 0, to: end, ticks: sinceTicks(end) },
      y: { most: Math.max(1, parts), fmt: num },
      marks,
      extra,
      height: 180,
      label: 'Parts compressed since compressing began',
    }),
    exact
      ? null
      : muted(
          paces.get(runKey(r)) === null
            ? 'Reading the time of each part…'
            : "This log doesn't say when each part was done: each VOD climbs straight from its start to its end.",
        ),
  );
}

/** A run's VODs and what happened to each. */
function vodTable(app, r) {
  const info = new Map((r.vods || []).map((v) => [String(v.vodId), v]));
  const took = (p, k) => (lengthsOf(p)[k] ? span(lengthsOf(p)[k]) : ''),
    opening = (p) => {
      const x = lengthsOf(p);
      return Math.max(0, x.ms - x.check - x.save - x.compress);
    };
  return table(
    [
      ['Channel', (p) => p.channel || p.vodId],
      ['Title', (p) => p.title || '', 'title'],
      [
        'Result',
        (p) =>
          !p.ok
            ? badge(`Failed: ${p.error}`, 'bad')
            : !p.muted
              ? badge('Nothing muted')
              : !p.restorable
                ? badge('All deleted')
                : p.saved >= p.restorable
                  ? badge('Saved', 'good')
                  : badge('Partly saved', 'warn'),
      ],
      ['Muted', (p) => num(p.muted), 'num'],
      ['Still on Twitch', (p) => num(p.restorable), 'num'],
      ['Saved', (p) => num(p.saved), 'num'],
      [
        'Size',
        (p) => {
          const b = (info.get(String(p.vodId)) || {}).bytes;
          return b ? `${size(b)}${p.after && p.after.freed ? ` → ${size(b - p.after.freed)}` : ''}` : '';
        },
        'num',
      ],
      ['Opening', (p) => span(opening(p)), 'num'],
      ['Checking', (p) => took(p, 'check'), 'num'],
      ['Saving', (p) => took(p, 'save'), 'num'],
      ['Compressing', (p) => (p.after ? span(p.after.ms) : took(p, 'compress')), 'num'],
    ],
    r.phases,
    { onrow: (p) => app.openVod(p.vod) },
  );
}

/**
 * Its requests, on a clock that stops while the computer sleeps: sent each
 * second, in steps of a few seconds when the run is long. Percentiles are
 * rounded up to their bucket.
 */
async function requests(app, r, out, open) {
  fill(out, el('h2', null, 'Requests'), muted('Reading them…'));
  let got;
  try {
    got = await app.d.query({ run: r.id, stages: ['request', 'save'], limit: LIMIT });
  } catch (e) {
    got = { lines: [], error: e.message };
  }
  const sleeps = sleepsOf(app.d),
    x = awake(sleeps, 0);
  const list = requestBars(got.lines).map((b) =>
    Object.assign(b, {
      wait: b.wait - asleepMs(sleeps, b.start - b.wait, b.start),
      start: x(b.start),
      head: x(b.head),
      end: x(b.end),
    }),
  );
  if (!list.length) {
    fill(out, el('h2', null, 'Requests'), muted(got.error || 'None in the log any more.'));
    return;
  }
  const from = Math.min(...list.map((b) => b.start)),
    to = Math.max(...list.map((b) => b.end));
  const kinds = [...new Set(list.map((b) => b.kind))].sort(
    (a, b) => (a in CLS ? 0 : 1) - (b in CLS ? 0 : 1) || (a < b ? -1 : 1),
  );
  const total = Math.max(1, to - from),
    bin = [1, 2, 5, 10, 15, 30, 60, 120, 300].map((s) => s * 1000).find((s) => total / s <= 60) || 600000,
    nb = Math.ceil(total / bin);
  const count = (want) => {
    const c = new Array(nb).fill(0);
    for (const b of list) if (want(b.kind)) c[Math.min(nb - 1, Math.floor((b.start - from) / bin))]++;
    return c.map((v) => v / (bin / 1000));
  };
  const others = kinds.filter((k) => !CLS[k]),
    lines = kinds.filter((k) => CLS[k]).map((k) => [CLS[k], KINDS[k], count((x) => x === k)]);
  if (others.length) lines.push(['other dashed', 'Others', count((x) => !CLS[x])]);
  const per = (v) => (v >= 10 ? num(Math.round(v)) : String(Math.round(v * 10) / 10));
  const series = lines.map(([cls, name, v]) => ({
    cls,
    name,
    step: true,
    dots: false,
    points: v
      .map((y, i) => ({ x: i * bin, y, tip: `${since(i * bin)} in: ${per(y)} ${name.toLowerCase()} a second` }))
      .concat([{ x: nb * bin, y: v[nb - 1] }]),
  }));
  const most = Math.max(1, ...lines.flatMap(([, , v]) => v));
  const steps = partSteps(got.lines, sleeps);
  const rows = kinds.map((k) => {
    const mine = list.filter((b) => b.kind === k),
      hist = {},
      statuses = {};
    for (const b of mine) {
      const x = bucketOf(b.head - b.start);
      hist[x] = (hist[x] || 0) + 1;
      statuses[b.status] = (statuses[b.status] || 0) + 1;
    }
    const worst = Math.max(...mine.map((b) => b.head - b.start));
    return {
      k,
      n: mine.length,
      bytes: mine.reduce((n, b) => n + b.bytes, 0),
      median: Math.min(worst, percentile(hist, 0.5)),
      slow: Math.min(worst, percentile(hist, 0.95)),
      worst,
      wait: Math.max(...mine.map((b) => b.wait)),
      statuses,
    };
  });
  fill(
    out,
    el(
      'div',
      { class: 'detail-head spaced' },
      el('h2', null, 'Requests'),
      el('span', { class: 'muted' }, `${num(list.length)} in ${hms(to - from)}${got.more ? ' (the newest only)' : ''}`),
    ),
    muted(`Requests sent each second${bin > 1000 ? `, counted over ${since(bin)}` : ''}.`),
    legend(series.map((s) => [s.cls, s.name])),
    lineChart(series, {
      x: { from: 0, to: nb * bin, ticks: sinceTicks(nb * bin) },
      y: { most, fmt: per },
      height: 150,
      label: 'Requests sent each second',
    }),
    table(
      [
        ['For', (x) => x.k],
        ['Requests', (x) => num(x.n), 'num'],
        [
          'Answers',
          (x) =>
            Object.entries(x.statuses)
              .map(([s, n]) => `${s}: ${num(n)}`)
              .join(', '),
        ],
        ['Downloaded', (x) => size(x.bytes), 'num'],
        ['Half under', (x) => span(x.median), 'num'],
        ['5% over', (x) => span(x.slow), 'num'],
        ['Slowest', (x) => span(x.worst), 'num'],
        ['Longest wait for a slot', (x) => span(x.wait), 'num'],
      ],
      rows,
      { onrow: (x) => app.go('trace', { run: r.id, stages: ['request'], kind: x.k }) },
    ),
    steps.n ? [el('h2', null, `Where the time of a saved part went`), partBars(steps)] : '',
    fold(open, 'waterfall', `Each request, one by one`, waterfall(app, list)),
  );
}
/** How long each step of a part took, on average. */
export const partBars = (s) =>
  el(
    'div',
    null,
    bars(
      s.steps.map((x) => ({
        label: x.label,
        value: x.sum / s.n,
        text:
          x.median === undefined
            ? `${span(x.mean)} on average`
            : `${span(x.sum / s.n)} on average, 5% over ${span(x.slow)}`,
      })),
    ),
    muted(`From ${plural(s.n, 'saved part')}. Several are saved at once, so these add up to more than the run's time.`),
  );

/** The requests as bars: waiting for the answer, then the download. */
function waterfall(app, list) {
  const box = el('div'),
    slow = el('input', { type: 'checkbox' });
  let shown = WATERFALL;
  const draw = () => {
    const rows = slow.checked
      ? list
          .slice()
          .sort((a, b) => b.end - b.start - (a.end - a.start))
          .slice(0, shown)
          .sort((a, b) => a.start - b.start)
      : list.slice(0, shown);
    const from = Math.min(...rows.map((b) => b.start)),
      to = Math.max(...rows.map((b) => b.end));
    fill(
      box,
      el(
        'div',
        { class: 'filters' },
        el('label', null, slow, ' The slowest ones'),
        legend([
          ['head', 'Waiting for Twitch'],
          ['body', 'Downloading'],
          ['badbar', 'Failed'],
        ]),
      ),
      el(
        'div',
        { class: 'waterfall' },
        lanes(
          rows.map((b) => {
            const bad = severity(b.l) === 'bad',
              what = `${b.kind}, ${b.num == null ? '' : `part ${b.num}, `}${qualityName(b.q)}: ${b.status}`;
            return {
              label: link(
                `${b.num == null ? '' : b.num} ${qualityName(b.q)}`.trim() || b.kind,
                () => app.go('trace', { vod: b.vod, seg: b.num, stages: ['request'] }),
                what,
              ),
              bars: [
                {
                  cls: bad ? 'badbar' : 'head',
                  from: b.start,
                  to: b.head,
                  tip: `${what}, answered in ${span(b.head - b.start)}${b.wait ? ` after ${span(b.wait)} in the queue` : ''}`,
                },
                ...(b.end > b.head
                  ? [
                      {
                        cls: 'body',
                        from: b.head,
                        to: b.end,
                        tip: `${what}, ${size(b.bytes)} downloaded in ${span(b.end - b.head)}`,
                      },
                    ]
                  : []),
              ],
            };
          }),
          { from, to },
        ),
      ),
      list.length > shown
        ? el(
            'p',
            null,
            link(`Show ${num(Math.min(list.length - shown, 500))} more of ${num(list.length - shown)}`, () => {
              shown += 500;
              draw();
            }),
          )
        : '',
    );
  };
  slow.addEventListener('change', draw);
  draw();
  return box;
}
