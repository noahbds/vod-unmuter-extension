// Dev page: the Storage tab's top: the room saved sound takes, over time and
// in the days to come, and everything that was removed, with the reason.
import { span } from '../../../dev/analysis/findings/words.js';
import { forecast, growthFromSaves } from '../../../dev/analysis/lifespan.js';
import { lineChart, markersOf, timeAxis } from '../kit/graphs.js';
import { badge, card, el, legend, link, muted, num, plural, size, table, when } from '../kit/dev-ui.js';

const WHY = {
  deleteSavedVods: 'By hand',
  expireSaved: 'Too old',
  room: 'Storage limit',
  deleteSavedSegments: 'Watched',
};
/** The storage used over time. */
export function spaceOverTime(app) {
  const { d } = app,
    now = d.live ? Date.now() : d.now,
    samples = d.space || [],
    f = forecast(samples, d.vods, d.settings, now),
    box = el('div', { id: 'space' });
  const removed = d.stats
    .flatMap((s) => (s.removed || []).map((x) => Object.assign({ vod: s.vod }, x)))
    .sort((a, b) => a.t - b.t);
  const before = growthFromSaves(d.vods).filter((p) => !samples.length || p.at < samples[0].at),
    points = [
      ...before.map((p) => ({ x: p.at, y: p.b, guess: true })),
      ...samples.map((s) => ({
        x: s.at,
        y: s.b,
        tip: `${when(s.at)}: ${size(s.b)}, ${num(s.p)} parts of ${plural(s.v, 'VOD')}`,
      })),
    ];
  if (f.used) points.push({ x: now, y: f.used, tip: `Now: ${size(f.used)}` });
  const ahead = f.fullAt && f.fullAt - now < 90 * 864e5 ? Math.min(f.fullAt, now + 30 * 864e5) : 0,
    from = points.length ? points[0].x : now - 864e5,
    to = Math.max(now, ahead || 0);
  const known = points.filter((p) => !p.guess),
    drops = removed
      .filter((x) => x.t >= from)
      .map((x) => ({ from: x.t, to: x.t, kind: 'fault', tip: `${when(x.t)}: ${size(x.bytes)} removed, ${x.reason}` }));
  const series = [
    {
      cls: 'guess',
      name: 'From the saves still there',
      step: true,
      dots: false,
      points: before.map((p) => ({
        x: p.at,
        y: p.b,
        tip: `${when(p.at)}: ${size(p.b)} of what is saved now was already there`,
      })),
    },
    { cls: 'check', name: 'Saved sound', step: true, dots: known.length < 3, points: known },
  ];
  if (ahead)
    series.push({
      cls: 'save',
      name: 'If it goes on like this',
      dots: false,
      points: [
        { x: now, y: f.used },
        {
          x: ahead,
          y: f.used + (f.perDay * (ahead - now)) / 864e5,
          tip: `${when(ahead)}: ${size(f.used + (f.perDay * (ahead - now)) / 864e5)}`,
        },
      ],
    });
  const most = Math.max(f.used, ...series.flatMap((s) => s.points.map((p) => p.y))) * 1.1,
    limit = f.limit && f.limit < most * 4 ? { at: f.limit, text: `The limit: ${size(f.limit)}` } : null;
  box.append(
    el(
      'section',
      { class: 'cards' },
      card('Saved sound', size(f.used), `of ${plural(d.vods.filter((v) => v.segments > 0).length, 'VOD')}`),
      card(
        'Grows by',
        f.perDay === null ? 'Not known yet' : f.perDay > 0 ? `${size(f.perDay)} a day` : 'Nothing',
        f.from || 'after a day of samples',
      ),
      card(
        'Full',
        f.fullAt
          ? `In about ${span(f.fullAt - now)}`
          : f.limit && f.perDay > 0
            ? 'Already'
            : f.limit
              ? 'Not at this rate'
              : 'No limit set',
        f.limit
          ? `${f.what === 'limit' ? 'your limit' : 'what the browser allows'}: ${size(f.limit)}`
          : "the browser's own limit isn't known here",
        f.fullAt && f.fullAt - now < 3 * 864e5 ? 'warn' : '',
      ),
      card(
        'Kept for',
        f.keepDays ? `${f.keepDays} days` : 'Ever',
        f.keepDays ? 'then deleted, unless pinned: growth stops by itself' : '',
      ),
    ),
    el('h2', null, 'Over time'),
  );
  if (points.length > 1) {
    box.append(
      legend(series.filter((s) => s.points.length).map((s) => [s.cls === 'guess' ? 'other' : s.cls, s.name])),
      lineChart(
        series.filter((s) => s.points.length),
        {
          x: timeAxis(from, to),
          y: { most: limit ? Math.max(most, limit.at) : most, fmt: size, limit },
          marks: markersOf(d, from, to)
            .filter((m) => m.kind === 'version')
            .concat(drops),
          label: 'Room taken by saved sound',
        },
      ),
      muted(
        `${samples.length ? '' : 'No sample yet: the line is worked out from the dates of the saves still there, so what was deleted is missing. '}${drops.length ? 'A red dotted line: something was removed. ' : ''}${f.keepDays && ahead ? `Saves older than ${f.keepDays} days go by themselves, which this doesn't count.` : ''}`,
      ),
    );
  } else box.append(muted('Nothing saved yet.'));
  if (f.next.length && (f.what === 'limit' || f.keepDays))
    box.append(
      el('h2', null, 'What would go first'),
      table(
        [
          ['Saved', (v) => when(v.savedAt)],
          ['Channel', (v) => v.channel || v.vod],
          ['Title', (v) => v.title || '', 'title'],
          ['Size', (v) => size(v.bytes), 'num'],
          [
            'Goes',
            (v) =>
              f.keepDays && v.savedAt
                ? `${v.savedAt + f.keepDays * 864e5 > now ? `in ${span(v.savedAt + f.keepDays * 864e5 - now)}` : 'at the next look'}`
                : 'when the limit is reached',
            'num',
          ],
        ],
        f.next,
        { onrow: (v) => app.openVod(v.vod), can: (v) => app.vodByKey.has(v.vod) },
      ),
    );
  box.append(changes(app, removed));
  return box;
}

/** Saves and compressions come from their own traces, one row per pass. */
let only = false;
/** What was removed from storage, and why. */
function changes(app, removed) {
  const { d } = app,
    out = el('div', { id: 'changes' }),
    name = (vod) => {
      const v = app.vodByKey.get(vod);
      return v ? link(v.channel || 'VOD', () => app.openVod(vod)) : vod || '';
    };
  const rows = d.stats
    .flatMap((s) =>
      s.saves
        .filter((x) => x.added > 0)
        .map((x) => ({
          t: x.t,
          vod: s.vod,
          what: 'Saved',
          kind: 'good',
          parts: x.added,
          bytes: null,
          why: x.run ? `auto-save run ${x.run}` : 'while you watched, or by hand',
          l: { vod: s.vod, stages: ['save'] },
        }))
        .concat(
          s.vod
            ? s.compress
                .filter((x) => x.changed > 0)
                .map((x) => ({
                  t: x.t,
                  vod: s.vod,
                  what: 'Compressed',
                  kind: '',
                  parts: x.changed,
                  bytes: -x.freed,
                  why: x.encoder || '',
                  l: { vod: s.vod, stages: ['compress'] },
                }))
            : [],
        ),
    )
    .concat(
      removed.map((x) => ({
        t: x.t,
        vod: x.vod || (x.vods || [])[0],
        more: (x.vods || []).length - 1,
        what: 'Removed',
        kind: 'bad',
        parts: x.parts,
        bytes: -x.bytes,
        why: `${WHY[x.why] || ''}: ${x.reason}`,
        l: { stages: ['storage'], since: x.t - 1000, until: x.t + 1000 },
      })),
    )
    .sort((a, b) => b.t - a.t);
  const draw = () => {
    const list = only ? rows.filter((r) => r.what === 'Removed') : rows;
    out.replaceChildren(
      el('h2', null, 'What changed'),
      el(
        'div',
        { class: 'chips' },
        [
          [false, `Everything ${num(rows.length)}`],
          [true, `Removed ${num(removed.length)}`],
        ].map(([v, t]) =>
          el(
            'button',
            {
              type: 'button',
              class: `chip${only === v ? ' on' : ''}`,
              'aria-pressed': String(only === v),
              onclick: () => {
                only = v;
                draw();
              },
            },
            t,
          ),
        ),
      ),
      list.length
        ? table(
            [
              ['When', (r) => when(r.t)],
              ['What', (r) => badge(r.what, r.kind)],
              ['VOD', (r) => [name(r.vod), r.more > 0 ? ` and ${num(r.more)} more` : '']],
              ['Parts', (r) => num(r.parts), 'num'],
              ['Room', (r) => (r.bytes === null ? '' : `−${size(-r.bytes)}`), 'num'],
              ['Why', (r) => r.why],
              ['', (r) => link('Show', () => app.go('trace', r.l))],
            ],
            list.slice(0, 200),
          )
        : muted(only ? 'Nothing was removed since this is recorded.' : 'Nothing changed in this log.'),
    );
  };
  draw();
  return out;
}
