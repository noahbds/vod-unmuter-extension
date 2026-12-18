// Dev page: the Compression tab. What it's doing now, down to the part and
// the step, what waits for it, how it ended after each run, where it stood
// still, the encoder's restarts, and every VOD compressed.
import { COMPRESS, runsOf } from '../../../dev/analysis/findings/runs.js';
import { STALL_MS } from '../../../dev/analysis/stall.js';
import { compressBadge, runFacts, runKey, squeezed } from './runs-tab.js';
import { devAsk, runTool } from '../data/data.js';
import { compressPace, encoderRestarts } from '../../../dev/analysis/contexts.js';
import { later, lineChart, markersOf, timeAxis } from '../kit/graphs.js';
import {
  badge,
  card,
  el,
  fill,
  legend,
  link,
  long,
  muted,
  num,
  plural,
  select,
  size,
  span,
  table,
  when,
} from '../kit/dev-ui.js';

const TROUBLE = {
  restart: ['Started again', 'warn'],
  failed: ['Part left lossless', 'bad'],
  gaveUp: ['Given up until the next run', 'bad'],
};
/** How long each step of a part's compression took. */
export const stepTable = (app, steps) =>
  table(
    [
      ['VOD', (x) => link((app.vodByKey.get(x.vod) || {}).channel || x.vod, () => app.openVod(x.vod))],
      ['Part', (x) => (typeof x.num === 'number' ? x.num : ''), 'num'],
      ['Step', (x) => x.step],
      ['For', (x) => span(x.ms), 'num'],
      ['', (x) => (!/^wait/.test(x.lane) && x.ms >= STALL_MS[0] ? badge('Stands still', 'bad') : '')],
    ],
    steps,
  );

/** The Compression tab. */
export function compressTab(app) {
  const { d } = app;
  const now = el('div', { id: 'compressNow' }),
    past = el('div'),
    say = el('span', { class: 'muted' });
  const pace = el('div', { id: 'pace' });
  let waiting = null,
    locks = null,
    problem = '';
  const drawNow = () => {
    if (!d.live) return;
    const live = app.live && Date.now() - app.live.at < 20000 ? app.live : null;
    const steps = (live && live.steps) || [],
      at = live && (live.tabs.find((t) => t.compress) || {}).compress;
    const stuck = steps.some((x) => !/^wait/.test(x.lane) && x.ms >= STALL_MS[0]);
    fill(
      now,
      el('h2', null, 'Now'),
      el(
        'section',
        { class: 'cards' },
        card(
          'Compressing',
          steps.length ? (stuck ? 'Stands still' : 'Working') : live ? 'Nothing to do' : 'Not known',
          at ? squeezed(at) : live ? '' : 'turn Live on',
          stuck ? 'bad' : steps.length ? 'good' : '',
        ),
        card(
          'Waiting',
          waiting ? plural(waiting.length, 'VOD') : '…',
          waiting
            ? `${num(waiting.reduce((n, v) => n + v.parts, 0))} parts, ${size(waiting.reduce((n, v) => n + v.bytes, 0))}`
            : problem,
          waiting && waiting.length && !steps.length ? 'warn' : '',
        ),
        card(
          'Only one tab at a time',
          locks
            ? locks.held.includes('vod-unmuter-compress')
              ? `Held, ${num(locks.pending.filter((l) => l === 'vod-unmuter-compress').length)} in line`
              : 'Free'
            : '…',
          'the lock all Twitch tabs share',
        ),
      ),
      steps.length ? stepTable(app, steps) : '',
      el('div', { class: 'filters' }, start, say),
      waiting && waiting.length
        ? table(
            [
              ['Channel', (v) => v.channel || v.vod],
              ['Title', (v) => v.title || '', 'title'],
              ['Saved parts', (v) => num(v.parts), 'num'],
              ['Size', (v) => size(v.bytes), 'num'],
              ['Waiting since', (v) => when(v.since)],
            ],
            waiting,
            { onrow: (v) => app.openVod(v.vod) },
          )
        : '',
    );
  };
  const read = async () => {
    try {
      const s = await devAsk({ act: 'state' }, { open: false, quiet: true });
      waiting = s.waiting;
      locks = s.locks;
      problem = '';
    } catch (e) {
      problem = e.message;
    }
    drawNow();
  };
  const start = el(
    'button',
    {
      type: 'button',
      id: 'compressPending',
      onclick: async () => {
        start.disabled = true;
        try {
          const t = await runTool({ act: 'pending' }, (x) => {
            say.textContent = x.total
              ? `${num(x.done)} of ${num(x.total)} parts…`
              : `Started ${span(Date.now() - x.at)} ago…`;
          });
          say.textContent = `Done: ${size(t.result.freed)} freed.`;
        } catch (e) {
          say.textContent = `It failed: ${e.message}`;
        }
        start.disabled = false;
        read();
      },
    },
    'Compress what waits now',
  );

  const drawPast = () => {
    const runs = runsOf(app.d)
      .filter((r) => r.compression)
      .map((r) => ({ r, f: runFacts(r, app) }))
      .filter((x) => x.f.compression.kind !== 'none')
      .reverse();
    const done = app.d.stats
      .filter((s) => s.vod)
      .flatMap((s) => s.compress.map((c) => Object.assign({ vod: s.vod }, c)))
      .filter((c) => c.changed || c.failed)
      .sort((a, b) => b.t - a.t);
    const stalls = app.d.stats
      .flatMap((s) => (s.stalls || []).filter((x) => !x.what).map((x) => Object.assign({ vod: s.vod }, x)))
      .sort((a, b) => b.t - a.t);
    const restarts = app.d.stats
        .flatMap((s) => (s.restarts || []).map((x) => Object.assign({ vod: s.vod }, x)))
        .sort((a, b) => b.t - a.t),
      times = (k) => restarts.filter((x) => x.kind === k).length;
    const of = (k) => runs.filter((x) => x.f.compression.kind === k).length;
    const parts = done.reduce((n, c) => n + (c.changed || 0), 0),
      ms = done.reduce((n, c) => n + (c.changed ? c.ms : 0), 0);
    const name = (x) => (app.vodByKey.get(x.vod) || {}).channel || x.vod;
    fill(
      past,
      el(
        'section',
        { class: 'cards' },
        card(
          'After runs',
          `${num(of('done'))} of ${num(runs.length)} finished`,
          ['timeout', 'failed', 'closed', 'silent']
            .filter(of)
            .map((k) => `${num(of(k))} ${COMPRESS[k].toLowerCase()}`)
            .join(', '),
          of('timeout') || of('failed') ? 'bad' : '',
        ),
        card(
          'Compressed',
          plural(parts, 'part'),
          `${plural(done.length, 'time')}, ${size(done.reduce((n, c) => n + (c.freed || 0), 0))} freed`,
        ),
        card('Per part', parts ? span(ms / parts) : '–', 'with its neighbours read and written'),
        card(
          'Encoder restarts',
          num(times('restart')),
          restarts.length
            ? `${plural(times('failed'), 'part')} left lossless, given up ${plural(times('gaveUp'), 'time')}`
            : 'none recorded',
          times('gaveUp') || times('failed') ? 'bad' : times('restart') ? 'warn' : '',
        ),
      ),
      stalls.length
        ? [
            el('h2', null, 'Where it stood still'),
            table(
              [
                ['When', (x) => when(x.t)],
                ['VOD', name],
                ['Part', (x) => (x.num == null ? '' : x.num), 'num'],
                ['Step', (x) => x.step],
                ['For at least', (x) => span(x.ms), 'num'],
              ],
              stalls,
              { onrow: (x) => app.go('trace', { vod: x.vod, stages: ['compress'] }) },
            ),
          ]
        : '',
      restarts.length
        ? [
            el('h2', null, 'Encoder restarts'),
            el(
              'p',
              { class: 'muted' },
              'The encoder is started again when it says nothing for 30 s, or crashes, and its part is encoded once more.',
            ),
            table(
              [
                ['When', (x) => when(x.t)],
                [
                  'What',
                  (x) =>
                    badge(
                      x.kind === 'restart' && x.again ? 'Started again, 2nd time' : TROUBLE[x.kind][0],
                      TROUBLE[x.kind][1],
                    ),
                ],
                ['VOD', (x) => (x.vod ? name(x) : 'a measurement')],
                ['Part', (x) => (x.num == null ? '' : x.num), 'num'],
                ['Why', (x) => x.why + (x.left ? `, ${plural(x.left, 'part')} left to do` : '')],
                ['Had run for', (x) => (x.ranMs == null ? '' : long(x.ranMs)), 'num'],
                ['Parts it had done', (x) => (x.parts == null ? '' : num(x.parts)), 'num'],
                ['Frames unanswered', (x) => (x.unanswered == null ? '' : num(x.unanswered)), 'num'],
                ['Its tab', (x) => (x.hidden === undefined ? '' : x.hidden ? 'In the background' : 'In front')],
              ],
              restarts,
              { onrow: (x) => app.go('trace', { vod: x.vod, stages: ['compress'] }), can: (x) => !!x.vod },
            ),
          ]
        : '',
      pace,
      el('h2', null, 'After each run'),
      runs.length
        ? table(
            [
              ['Run', (x) => when(x.r.at)],
              ['Parts saved', (x) => num(x.f.parts), 'num'],
              [
                'Ended',
                (x) => [
                  compressBadge(x.f.compression),
                  x.f.compression.more ? el('span', { class: 'muted' }, ' another run went on') : '',
                ],
              ],
              ['Took', (x) => long(x.f.compression.ms), 'num'],
              ['VODs recorded', (x) => num(x.r.phases.filter((p) => p.after).length), 'num'],
              ['Freed', (x) => (x.f.compression.freed ? size(x.f.compression.freed) : ''), 'num'],
              ['Why', (x) => x.f.compression.error || (x.f.compression.inferred ? 'worked out from its length' : '')],
            ],
            runs,
            { onrow: (x) => app.openRun(runKey(x.r)) },
          )
        : muted('No run saved anything yet.'),
      el('h2', null, 'Each VOD'),
      done.length
        ? table(
            [
              ['When', (c) => when(c.t)],
              ['VOD', name],
              ['Compressed', (c) => num(c.changed), 'num'],
              ['Already small', (c) => num(c.already), 'num'],
              ['Left as they were', (c) => num(c.kept), 'num'],
              ['Failed', (c) => (c.failed ? badge(num(c.failed), 'bad') : ''), 'num'],
              ['Freed', (c) => size(c.freed), 'num'],
              ['Took', (c) => span(c.ms), 'num'],
              ['Per part', (c) => (c.changed ? span(c.ms / c.changed) : ''), 'num'],
              ['Encoder', (c) => (c.encoder ? `${c.encoder}, ${c.encoders} at once` : '')],
              ['Stretches', (c) => num(c.stretches), 'num'],
            ],
            done.slice(0, 200),
            { onrow: (c) => app.openVod(c.vod) },
          )
        : muted('Nothing compressed yet.'),
    );
  };
  later(pace, d.query({ stages: ['compress'], limit: 20000 }), (r) => paceChart(app, r.lines));
  drawNow();
  drawPast();
  if (d.live) read();
  return {
    el: el('div', { id: 'compression' }, now, past),
    refresh: () => {
      drawNow();
      drawPast();
    },
    tick: drawNow,
    live: true,
  };
}

/**
 * Time per part, in the order they were done: an encoder that gets slower
 * and slower, or a jump after it started again, shows at once.
 */
const ENCODERS = ['check', 'save', 'compress', 'other'],
  SESSION_GAP = 30 * 6e4;
let session = null;
/** Parts compressed over time. */
function paceChart(app, lines) {
  const points = compressPace(lines),
    head = el('h2', null, 'Time per part, in order');
  if (!points.length) return [head, muted('No compression in this log says how long each part took.')];
  const groups = [];
  for (const p of points) {
    const g = groups[groups.length - 1];
    if (!g || p.t - g[g.length - 1].t > SESSION_GAP) groups.push([p]);
    else g.push(p);
  }
  const box = el('div'),
    pick = select(
      { 'aria-label': 'Session' },
      groups
        .map((g, i) => [
          String(i),
          `${when(g[0].t)}, ${plural(
            g.reduce((n, p) => n + (p.parts || 1), 0),
            'part',
          )}`,
        ])
        .reverse(),
      session === null ? '' : session,
    );
  const draw = () => {
    const g = groups[Number(pick.value)],
      from = g[0].t,
      to = Math.max(g[g.length - 1].t, from + 6e4),
      names = [...new Set(g.map((p) => String(p.encoder ?? '')))].sort(),
      ms = g.map((p) => p.ms).sort((a, b) => a - b),
      first = g.slice(0, Math.ceil(g.length / 3)),
      end = g.slice(-Math.ceil(g.length / 3)),
      mean = (l) => l.reduce((n, p) => n + p.ms, 0) / l.length;
    const name = (p) => (app.vodByKey.get(p.vod) || {}).channel || p.vod,
      cut = ms[Math.floor(0.98 * (ms.length - 1))] * 1.3;
    const marks = encoderRestarts(app.d)
      .filter((r) => r.t >= from && r.t <= to)
      .map((r) => ({ from: r.t, to: r.t, kind: 'fault', tip: `${when(r.t)}: ${r.text}` }))
      .concat(markersOf(app.d, from, to).filter((m) => m.kind === 'asleep'));
    fill(
      box,
      names.length > 1
        ? legend(names.slice(0, 4).map((n, i) => [ENCODERS[i], /^\d*$/.test(n) ? `Encoder ${n || '?'}` : n]))
        : '',
      lineChart(
        names.map((n, i) => ({
          cls: ENCODERS[Math.min(i, 3)],
          name: n,
          points: g
            .filter((p) => String(p.encoder ?? '') === n)
            .map((p) => ({
              x: p.t,
              y: p.ms,
              tip: `${when(p.t)}: ${span(p.ms)}${p.mean ? ` a part, mean of ${num(p.parts)}` : `, part ${p.num}`} of ${name(p)}`,
              onclick: g.length <= 80 ? () => app.go('trace', { vod: p.vod, stages: ['compress'] }) : null,
            })),
        })),
        {
          x: timeAxis(from, to),
          y: { most: Math.max(1, Math.min(ms[ms.length - 1], cut)), fmt: span },
          marks,
          label: 'Time per compressed part',
        },
      ),
      muted(
        `${g.length > 5 ? `The last third took ${span(mean(end))} a part, the first ${span(mean(first))}. ` : ''}${ms[ms.length - 1] > cut ? `The slowest (${span(ms[ms.length - 1])}) is cut off at the top. ` : ''}${g.some((p) => p.mean) ? 'This log only has the mean of each stretch of parts. ' : ''}${marks.length ? 'Red dotted: an encoder started again.' : ''}`,
      ),
    );
  };
  if (!pick.value) pick.value = String(groups.length - 1);
  pick.addEventListener('change', () => {
    session = pick.value;
    draw();
  });
  draw();
  return [
    head,
    el(
      'div',
      { class: 'filters' },
      pick,
      link('Who held the lock: Timeline', () => app.go('timeline')),
    ),
    box,
  ];
}
