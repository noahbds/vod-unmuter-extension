// Dev page: the Auto-save runs tab. Every run on one time axis, then a row
// each; a click opens the run (dev-run.js). Saving and compressing are told
// apart everywhere: only saving races against Twitch.
import { COMPRESS, runsOf, sleepsOf } from '../../../dev/analysis/findings/runs.js';
import { VU_AUTO_CHECK_NOW } from '../../../common/messages.js';
import { asleepMs } from '../../../dev/analysis/sleep.js';
import { askBackground } from '../data/data.js';
import { lanes } from '../kit/charts.js';
import { badge, el, fill, legend, link, long, muted, num, plural, select, span, table, when } from '../kit/dev-ui.js';

const H = 36e5,
  GAP = 50 * 6e4;
/** A run's key. */
export const runKey = (r) => String(r.id || r.at);
export const STARTED_BY = { alarm: 'Every 20 min', asked: 'You (Check now)', 'end-watch': 'New muting seen' };
/** What started a run, in words. */
export const startedBy = (r) => STARTED_BY[r.kind] || r.kind;
const MARKS = {
  installed: 'Extension installed or reloaded',
  'browser started': 'Browser started',
  'browser-start': 'Browser started',
  'failure switches': 'Failure switches',
};
const C_LEVEL = { timeout: 'bad', failed: 'bad', closed: 'warn', silent: 'warn', done: 'good' };

/** A run in numbers: what the list and its own page both say. */
export function runFacts(r, app) {
  const p = r.phases,
    live = liveOf(app, r);
  const failed = p.filter((x) => !x.ok),
    withSound = p.filter((x) => x.ok && x.restorable);
  const left = r.work ? Math.max(0, r.work.length - p.length) : 0;
  const saving = !!app.d.live && left > 0 && !r.finishedAt && !r.closedAt && Date.now() - r.at < 60 * 6e4;
  const savedTo = r.finishedAt || (saving ? Date.now() : Math.max(r.at + (r.ms || 0), ...p.map((x) => x.t)));
  const sleeps = sleepsOf(app.d);
  const c =
    r.compression && r.compression.kind === 'done' && !withSound.length
      ? Object.assign({}, r.compression, { kind: 'none' })
      : r.compression;
  return {
    live,
    saving,
    left,
    failed,
    withSound,
    savedTo,
    sleeps,
    compression: c,
    gone: p.filter((x) => x.ok && x.muted && !x.restorable),
    quiet: p.filter((x) => x.ok && !x.muted),
    parts: p.reduce((n, x) => n + (x.saved || 0), 0),
    short: withSound.reduce((n, x) => n + Math.max(0, x.restorable - (x.saved || 0)), 0),
    saveMs: p.length || saving ? savedTo - r.at - asleepMs(sleeps, r.at, savedTo) : null,
    worked: !!(p.length || (r.work && r.work.length)),
  };
}
/** A badge for how a run's compression went. */
export const compressBadge = (c) => (c ? badge(COMPRESS[c.kind], C_LEVEL[c.kind]) : '');

/**
 * What the open Twitch tabs say about run `r` now: the VODs it's at, and
 * the compression after it.
 */
function liveOf(app, r) {
  const tabs = (app.d.live && app.live && Date.now() - app.live.at < 20000 && app.live.tabs) || [];
  const done = new Set(r.phases.map((p) => p.vod)),
    jobs = new Map();
  if (!r.finishedAt)
    for (const t of tabs) for (const j of t.jobs) if (j.auto && j.run === r.id && !done.has(j.vod)) jobs.set(j.vod, j);
  return {
    jobs: [...jobs.values()],
    compress: r.finishedAt && !r.compressedAt ? (tabs.find((t) => t.compress) || {}).compress : null,
  };
}
/** What a run in progress is doing, in words. */
export const doing = (j) =>
  j.room
    ? `storage nearly full: first compressing ${num(j.room.done)} of ${num(j.room.total)} older parts`
    : j.compressing
      ? `compressing ${num(j.compressDone)} of ${num(j.compressTotal)}`
      : j.checked < j.muted && !j.finished
        ? `checking ${num(j.checked)} of ${num(j.muted)}`
        : `saving ${num(j.saved)} of ${num(j.restorable)}`;
/** How far a compression is, in words. */
export const squeezed = (c) =>
  `compressing ${num(c.done)} of ${plural(c.total, 'part')}${c.vods > 1 ? `, ${plural(c.vods, 'VOD')}` : ''}${c.silentMs > 6e4 ? `, nothing new for ${span(c.silentMs)}` : ''}`;

/** What went wrong in a run, in a few words. */
export function runProblems(r, f) {
  const out = [];
  if (/^skipped/.test(r.result || '')) out.push(['Skipped, the one before was still going', '']);
  else if (/^(error|could not|waiting)/.test(r.result || '')) out.push([r.result, 'bad']);
  if (r.closedAt && !r.finishedAt) out.push([`Tab closed, ${plural(f.left, 'VOD')} left`, 'warn']);
  else if (f.left && !f.saving && !r.finishedAt) out.push([`Never finished, ${plural(f.left, 'VOD')} left`, 'bad']);
  if (f.failed.length) out.push([`${plural(f.failed.length, 'VOD')} failed`, 'bad']);
  if (f.short) out.push([`${plural(f.short, 'part')} not saved`, 'warn']);
  return out;
}

const SPANS = { 6: 'Last 6 hours', 24: 'Last 24 hours', 72: 'Last 3 days', 168: 'Last 7 days' };
/** Kept between visits */
let view = { hours: '24', show: 'worked' };

/** The Runs tab. */
export function runsTab(app) {
  const box = el('div'),
    out = el('div'),
    asked = el('div', { id: 'runAsked' });
  const hours = select({ 'aria-label': 'Time shown' }, Object.entries(SPANS), view.hours);
  const show = select(
    { 'aria-label': 'Runs shown' },
    [
      ['worked', 'Runs that did something'],
      ['bad', 'Runs with a problem'],
      ['all', 'Every run'],
    ],
    view.show,
  );
  const draw = () => {
    view = { hours: hours.value, show: show.value };
    const runs = runsOf(app.d),
      to = app.d.live ? Date.now() : app.d.now,
      from = to - Number(hours.value) * H;
    const rows = runs
      .map((r) => ({ r, f: r.isRun ? runFacts(r, app) : null }))
      .filter((x) => x.r.at >= from || x.r.end > from);
    const bad = ({ r, f }) =>
      f &&
      (runProblems(r, f).some((p) => p[1]) ||
        ['timeout', 'failed', 'closed', 'silent'].includes((f.compression || {}).kind));
    const listed = rows.filter((x) =>
      show.value === 'all' ? true : show.value === 'bad' ? bad(x) : x.f ? x.f.worked || x.f.saving || bad(x) : true,
    );
    const sleeps = sleepsOf(app.d).filter((s) => s.to > from),
      worked = rows.filter((x) => x.f && x.f.worked);
    const open = (r) => () => app.openRun(runKey(r));
    const idle = rows.filter((x) => x.f).length - worked.length;
    fill(
      out,
      worked.length || sleeps.length
        ? el(
            'div',
            null,
            lanes(
              [
                {
                  label: 'Saving',
                  bars: worked.map(({ r, f }) => ({
                    cls: 'save',
                    from: r.at,
                    to: f.savedTo,
                    tip: `${when(r.at)}: saving ${plural(f.parts, 'part')} took ${long(f.saveMs)}`,
                    onclick: open(r),
                  })),
                },
                {
                  label: 'Compressing',
                  bars: worked
                    .filter(
                      ({ f }) =>
                        f.compression &&
                        f.compression.kind !== 'none' &&
                        (f.compression.ms !== null || f.compression.kind === 'running'),
                    )
                    .map(({ r, f }) => ({
                      cls: f.compression.kind === 'timeout' ? 'stuck' : 'compress',
                      from: r.finishedAt,
                      to: r.compressedAt || to,
                      tip: `${when(r.finishedAt)}: ${COMPRESS[f.compression.kind].toLowerCase()}${f.compression.ms !== null ? `, ${long(f.compression.ms)}` : ''}`,
                      onclick: open(r),
                    })),
                },
                ...(sleeps.length
                  ? [
                      {
                        label: 'Computer asleep',
                        bars: sleeps.map((s) => ({
                          cls: 'sleep',
                          from: s.from,
                          to: s.to,
                          tip: `Asleep ${span(s.to - s.from)}, from ${when(s.from)}`,
                        })),
                      },
                    ]
                  : []),
              ],
              { from, to, clock: true },
            ),
            worked.some(({ f }) => (f.compression || {}).kind === 'timeout')
              ? legend([
                  ['save', 'Saving'],
                  ['compress', 'Compressing'],
                  ['stuck', 'Compressing never answered'],
                ])
              : null,
          )
        : '',
      listed.length
        ? runTable(app, listed.reverse())
        : muted(
            show.value === 'bad'
              ? 'No run with a problem in this time.'
              : `No run did anything in this time${idle ? ` (${plural(idle, 'run')} found nothing to save)` : ''}.`,
          ),
      idle && show.value !== 'all'
        ? el(
            'p',
            { class: 'muted' },
            `${plural(idle, 'run')} found nothing to save. `,
            link('Show every run', () => {
              show.value = 'all';
              draw();
            }),
          )
        : '',
    );
  };
  for (const s of [hours, show]) s.addEventListener('change', draw);
  box.append(
    el(
      'div',
      { class: 'filters' },
      hours,
      show,
      el('span', { class: 'grow' }),
      app.d.live ? controls(app, asked) : null,
    ),
    asked,
    out,
  );
  draw();
  return { el: box, refresh: draw, live: true };
}

/** The runs as a table. */
function runTable(app, rows) {
  const cols = [
    ['Started', ({ r }) => when(r.at)],
    ['Started by', ({ r }) => startedBy(r)],
    ['VODs', ({ r, f }) => (r.work && r.work.length ? num(r.work.length) : ''), 'num'],
    [
      'Found',
      ({ f }) =>
        [
          f.withSound.length ? `${num(f.withSound.length)} with sound` : '',
          f.gone.length ? `${num(f.gone.length)} all deleted` : '',
          f.quiet.length ? `${num(f.quiet.length)} not muted` : '',
        ]
          .filter(Boolean)
          .join(', ') || (f.worked ? '' : 'nothing to save'),
    ],
    ['Parts saved', ({ f }) => (f.parts ? el('b', null, num(f.parts)) : ''), 'num'],
    [
      'Saving took',
      ({ f }) => (f.saving ? el('span', { class: 'going' }, `saving, ${long(f.saveMs)}`) : long(f.saveMs)),
      'num',
    ],
    [
      'Compressing',
      ({ r, f }) => {
        const c = f.compression;
        return !c || c.kind === 'none'
          ? ''
          : f.live.compress
            ? el('span', { class: 'going' }, squeezed(f.live.compress))
            : [compressBadge(c), c.ms !== null && c.kind === 'done' ? ` ${long(c.ms)}` : ''];
      },
    ],
    ['Problems', ({ r, f }) => runProblems(r, f).map(([t, k]) => badge(t, k))],
  ];
  const body = rows.flatMap(({ r, f }) => {
    if (!f)
      return [
        el(
          'tr',
          { class: 'marker' },
          el('td', null, when(r.at)),
          el(
            'td',
            { colspan: String(cols.length - 1) },
            `${MARKS[r.kind] || r.kind}${r.reason ? ` (${r.reason})` : ''}`,
          ),
        ),
      ];
    const tr = el(
      'tr',
      { class: 'click', tabindex: '0', 'data-run': runKey(r), onclick: () => app.openRun(runKey(r)) },
      cols.map(([, cell, c]) => el('td', { class: c }, cell({ r, f }))),
    );
    tr.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') app.openRun(runKey(r));
    });
    if (!(r.gap > GAP)) return [tr];
    const why =
      r.gapAsleep > r.gap / 2
        ? `the computer was asleep for ${span(r.gapAsleep)} of it`
        : (r.inGap || []).length
          ? r.inGap.map((x) => `${(MARKS[x.kind] || x.kind).toLowerCase()} at ${when(x.at)}`).join(', ')
          : 'asleep or off, or the browser closed';
    return [
      tr,
      el(
        'tr',
        { class: 'marker gaprow' },
        el('td', { colspan: String(cols.length) }, `Nothing ran for ${span(r.gap)}: ${why}`),
      ),
    ];
  });
  return el(
    'div',
    { class: 'scroll' },
    el(
      'table',
      { id: 'runs' },
      el(
        'thead',
        null,
        el(
          'tr',
          null,
          cols.map(([t, , c]) => el('th', { class: c }, t)),
        ),
      ),
      el('tbody', null, body),
    ),
  );
}

/** Run now, and what a run would pick. */
export const decisionTable = (app, list) =>
  table(
    [
      ['Channel', (x) => x.channel],
      [
        'VOD',
        (x) => {
          const v = app.vods.find((y) => y.vodId && y.vodId === String(x.vodId));
          return v && v.key ? link(x.vodId, () => app.openVod(v.key), v.title) : x.vodId;
        },
      ],
      ['Ended', (x) => (x.live ? 'live' : when(Date.parse(x.endedAt)))],
      ['Muted', (x) => (x.muted == null ? '?' : `${num(x.muted)} s`), 'num'],
      ['Saved', (x) => (x.restorable ? `${num(x.saved)} of ${num(x.restorable)}` : ''), 'num'],
      ['Decision', (x) => (/^to save/.test(x.why) ? el('b', null, x.why) : x.why)],
    ],
    list.slice().sort((a, b) => /^to save/.test(b.why) - /^to save/.test(a.why)),
  );

/** The Runs tab's buttons. */
function controls(app, out) {
  const say = (...x) => fill(out, ...x);
  const go = (label, all, title) =>
    el(
      'button',
      {
        type: 'button',
        title,
        onclick: async (e) => {
          const b = e.target;
          b.disabled = true;
          say(muted('Starting a run…'));
          const r = await askBackground({ vu: VU_AUTO_CHECK_NOW, all });
          b.disabled = false;
          say(
            el(
              'p',
              null,
              r.error
                ? `It didn't start: ${r.error}`
                : r.busy
                  ? 'A run is already going: another one follows it.'
                  : r.noTab
                    ? 'It needs a Twitch tab, and none could be opened.'
                    : r.noAccess
                      ? "The extension isn't allowed on twitch.tv."
                      : r.work
                        ? `Started: ${plural(r.work, 'VOD')} sent.`
                        : r.ok === false
                          ? 'It could not reach the Twitch tab.'
                          : 'It ran: nothing to save.',
            ),
          );
        },
      },
      label,
    );
  const preview = el(
    'button',
    {
      type: 'button',
      id: 'preview',
      title: 'Asks Twitch and chooses like a run would. Nothing is saved or remembered.',
      onclick: async () => {
        preview.disabled = true;
        say(muted('Asking Twitch…'));
        const r = await askBackground({ vu: 'devPreview' });
        preview.disabled = false;
        if (r.error) {
          say(el('p', null, `The preview failed: ${r.error}`));
          return;
        }
        say(
          el(
            'section',
            { class: 'panel' },
            el(
              'div',
              { class: 'detail-head' },
              el('h2', null, `The next run would save ${plural(r.work.length, 'VOD')}`),
              el(
                'span',
                { class: 'muted' },
                `${plural(r.channels, 'channel')}, asked in ${span(r.ms)}, nothing was started`,
              ),
              el('span', { class: 'grow' }),
              link('Close', () => say()),
            ),
            r.errors.length
              ? el('p', { class: 'bad' }, `Not read: ${r.errors.map((x) => `${x.channel} (${x.error})`).join(', ')}`)
              : null,
            r.decisions.length ? decisionTable(app, r.decisions) : muted('No recent VOD.'),
          ),
        );
      },
    },
    'Preview the next run',
  );
  return [
    preview,
    go('Run now', false, 'As the menu\'s "Check now": also VODs looked at a moment ago'),
    go('Run now, older VODs too', true, 'Every VOD of the last 7 days at once, instead of 2 per run'),
  ];
}
