// Dev page: the Race tab. Twitch mutes a stream's parts minutes after its end,
// then deletes their originals: how fast each VOD was noticed, checked and
// saved, and how long the sound stays (src/dev/analysis/race.js).
import { median, raceOf, survival } from '../../../dev/analysis/race.js';
import { span as spanOf } from '../../../dev/analysis/findings/words.js';
import { channelAges, LOOK_AGES } from '../../../dev/analysis/inspect.js';
import { noticedVsLost, perDay } from '../../../dev/analysis/lifespan.js';
import { sinceDots } from '../kit/charts.js';
import { lifeChart } from './channel-tab.js';
import { grid, logHours, markersOf, scatter, stacked } from '../kit/graphs.js';
import {
  badge,
  bars,
  card,
  el,
  fill,
  legend,
  link,
  muted,
  num,
  plural,
  select,
  span,
  table,
  when,
} from '../kit/dev-ui.js';

const ROWS = 25;
let channel = '';
/** The Race tab: how fast muted parts are deleted. */
export function raceTab(app) {
  const box = el('div', { id: 'race' });
  const draw = () => {
    const all = raceOf(app.d),
      names = [...new Map(all.filter((x) => x.v.channel).map((x) => [x.v.channel.toLowerCase(), x.v.channel]))].sort(
        (a, b) => (a[0] < b[0] ? -1 : 1),
      );
    if (channel && !names.some(([k]) => k === channel)) channel = '';
    const pick = select({ 'aria-label': 'Channel' }, [['', 'Every channel'], ...names], channel);
    pick.addEventListener('change', () => {
      channel = pick.value;
      draw();
    });
    const list = channel ? all.filter((x) => x.v.channel && x.v.channel.toLowerCase() === channel) : all;
    const step = (k) => list.map((x) => x.steps[k]);
    const stat = (title, k, about) => {
      const n = step(k).filter((x) => x !== null).length;
      return card(
        title,
        n ? spanOf(median(step(k))) : '–',
        n ? `half of ${plural(n, 'VOD')}; 1 in 10 over ${spanOf(median(step(k), 0.9))}` : about,
      );
    };
    const muting = app.vods.filter((v) => !channel || String(v.channel).toLowerCase() === channel),
      goneFirst = muting.reduce((n, v) => n + v.goneFirst, 0);
    const ages = survival(app.d, channel).filter((r) => r.vods);
    fill(
      box,
      el('div', { class: 'filters' }, pick),
      el(
        'section',
        { class: 'cards' },
        stat('Stream ended → muting seen', 'muted', 'no VOD seen'),
        stat('Muting seen → checked', 'check', 'no VOD seen'),
        stat('Checked → saved', 'save', 'no VOD saved'),
        stat('Stream ended → saved', 'total', 'no VOD saved'),
        card(
          'Gone before the first check',
          plural(goneFirst, 'part'),
          `of ${num(muting.reduce((n, v) => n + v.muted, 0))} muted: nothing could save them`,
          goneFirst ? 'warn' : 'good',
        ),
        card(
          'Lost before saving',
          plural(
            list.reduce((n, x) => n + x.lost, 0),
            'part',
          ),
          'there at one check, deleted at the next',
          list.some((x) => x.lost) ? 'bad' : 'good',
        ),
      ),
      el('h2', null, 'How long Twitch keeps the sound'),
      curves(app, channel),
      ages.length
        ? [
            bars(
              ages.map((r) => ({
                label: r.label,
                value: r.of ? (100 * r.left) / r.of : 0,
                text: `${Math.round((100 * r.left) / Math.max(1, r.of))}%`,
              })),
              100,
            ),
            muted(
              'Muted parts still on Twitch, by time since the stream ended. Only VODs that were checked at that age count.',
            ),
            table(
              [
                ['Since the end', (r) => r.label],
                ['VODs checked', (r) => num(r.vods), 'num'],
                ['Muted parts', (r) => num(r.of), 'num'],
                ['Still there', (r) => num(r.left), 'num'],
                ['VODs with all of it', (r) => num(r.whole), 'num'],
                ['VODs with none', (r) => num(r.none), 'num'],
              ],
              ages,
            ),
          ]
        : muted("No check after a stream's end yet."),
      channel ? '' : agesGrid(app),
      perDays(app, channel),
      lost(app, channel),
      el('h2', null, 'Each VOD'),
      list.length
        ? [
            legend([
              ['other', 'Muting seen'],
              ['check', 'First check'],
              ['save', 'Last part saved'],
            ]),
            sinceDots(
              list.slice(0, ROWS).map((x) => ({
                label: link(
                  x.v.channel || x.v.vodId || 'VOD',
                  () => (x.v.key ? app.openVod(x.v.key) : null),
                  x.v.title,
                ),
                dots: [
                  ['other', x.liveMuted || !x.mutedFrom ? null : x.mutedAt, 'muting seen'],
                  ['check', x.checkedAt, `first check, ${num(x.left)} of ${num(x.of)} parts still there`],
                  ['save', x.savedAt, 'last part saved'],
                ]
                  .filter(([, t]) => t)
                  .map(([cls, t, what]) => ({
                    cls,
                    ms: t - x.endedAt,
                    tip: `${span(Math.max(0, t - x.endedAt))} after the end: ${what}`,
                  })),
              })),
            ),
            muted(
              `Time since the stream ended${list.length > ROWS ? `, for the newest ${ROWS} of ${num(list.length)} VODs` : ''}.`,
            ),
            table(
              [
                ['Channel', (x) => x.v.channel || ''],
                ['Ended', (x) => when(x.endedAt)],
                [
                  'Muting seen after',
                  (x) =>
                    x.liveMuted
                      ? 'while live'
                      : x.mutedAt
                        ? el(
                            'span',
                            {
                              'data-tip': x.mutedFrom
                                ? `It happened in the ${span(x.mutedAt - x.mutedFrom)} before`
                                : 'Already muted at the first look',
                            },
                            `${x.mutedFrom ? '' : 'under '}${span(Math.max(0, x.mutedAt - x.endedAt))}`,
                          )
                        : '',
                  'num',
                ],
                ['Checked after', (x) => (x.checkedAt ? span(x.checkedAt - x.endedAt) : ''), 'num'],
                ['Still there then', (x) => (x.of ? `${num(x.left)} of ${num(x.of)}` : ''), 'num'],
                ['Saved after', (x) => (x.savedAt ? span(x.steps.total) : ''), 'num'],
                ['Saved', (x) => num(x.saved), 'num'],
                ['Lost', (x) => (x.lost ? badge(num(x.lost), 'bad') : ''), 'num'],
              ],
              list,
              { can: (x) => !!x.v.key, onrow: (x) => app.openVod(x.v.key) },
            ),
          ]
        : muted("No stream's end was seen yet."),
    );
  };
  draw();
  return { el: box, refresh: draw };
}

/**
 * One line per channel would be a tangle: the one chosen, or the two that
 * lost the most, against the rest.
 */
const CLS = ['check', 'save'];
/** What share of muted parts is left, by the VODs' age. */
function curves(app, channel) {
  const name = (r) => String(r.channel || '').toLowerCase(),
    by = new Map();
  for (const r of app.archive)
    if (r.looks.length && r.endedAt) {
      if (!by.has(name(r))) by.set(name(r), []);
      by.get(name(r)).push(r);
    }
  const gone = (l) =>
    l.reduce((n, r) => {
      const x = r.looks[r.looks.length - 1];
      return n + 1 - x.left / Math.max(1, x.of);
    }, 0);
  const picked = channel
    ? [channel]
    : [...by]
        .filter(([k, l]) => k && l.length > 1 && gone(l) > 0)
        .sort((a, b) => gone(b[1]) - gone(a[1]))
        .slice(0, 2)
        .map(([k]) => k);
  const back = app.behind(),
    chart = lifeChart([
      ...picked
        .filter((k) => by.has(k))
        .map((k, i) => ({ cls: CLS[i], name: by.get(k)[0].channel, records: by.get(k) })),
      {
        cls: 'other',
        name: picked.length ? 'Every other channel' : 'Every channel',
        records: app.archive.filter((r) => !picked.includes(name(r))),
      },
      ...(back
        ? [{ cls: 'behind', name: back.name, records: back.archive.filter((r) => !channel || name(r) === channel) }]
        : []),
    ]);
  return chart
    ? [
        chart,
        muted(
          `Share of the muted parts still there. Each VOD counts until its last check${channel ? '' : picked.length ? ': the channels that lost the most, against the rest' : ''}. Kept for good, also for VODs no longer in the log.`,
        ),
      ]
    : '';
}
/** Each channel, by age: which ones can't wait. */
function agesGrid(app) {
  const rows = channelAges(app.archive);
  if (!rows.length) return '';
  return [
    el('h2', null, 'Still there, by channel and age'),
    grid(
      rows.map((r) => ({
        label: link(r.name, () => app.go('channel', r.key)),
        cells: r.cells.map((c, i) => {
          const s = c.of ? c.left / c.of : null;
          return {
            share: s,
            cls: s > 0.6 ? 'over' : '',
            text: c.of ? `${Math.round(100 * s)}%` : '',
            tip: c.of
              ? `${r.name}, ${LOOK_AGES[i][1]} after the end: ${num(c.left)} of ${num(c.of)} muted parts left, in ${plural(c.vods, 'VOD')}`
              : 'Never looked at then',
          };
        }),
      })),
      LOOK_AGES.map(([, t]) => t),
      { wide: true },
    ),
    muted(
      'The share of muted parts Twitch still had. Outlined: never looked at at that age. The channels with the most VODs first.',
    ),
  ];
}
/** Was it late, or was it already gone? */
function lost(app, channel) {
  const list = noticedVsLost(app.archive).filter((x) => !channel || String(x.r.channel).toLowerCase() === channel),
    x = logHours();
  if (list.length < 2) return '';
  const late = list.filter((p) => p.hours > 1),
    share = (l) => (l.length ? `${Math.round((100 * l.reduce((n, p) => n + p.gone, 0)) / l.length)}%` : '–'),
    soon = list.filter((p) => p.hours <= 1);
  return [
    el('h2', null, 'Late, or already gone?'),
    scatter(
      list.map((p) => ({
        x: p.hours,
        y: p.gone,
        cls: p.gone > 0.5 ? 'badbar' : p.gone ? 'save' : 'check',
        tip: `${p.r.channel}: first checked ${span(p.hours * 36e5)} after the end, ${Math.round(100 * p.gone)}% of ${num(p.parts)} parts already gone`,
        onclick: p.r.key ? () => app.openVod(p.r.key) : null,
      })),
      {
        x,
        y: {
          ticks: [
            [0, '0%'],
            [0.5, '50%'],
            [1, '100%'],
          ],
        },
        label: 'How late each VOD was first checked, and how much was gone',
      },
    ),
    muted(
      `One dot per VOD: how long after the end it was first checked, and how much of its muted sound was already gone. Checked within an hour: ${share(soon)} gone on average (${num(soon.length)}). Later: ${share(late)} (${num(late.length)}). Dots high on the left: nothing would have saved them.`,
    ),
  ];
}

/** Parts saved and lost, by day. */
function perDays(app, channel) {
  const { d } = app,
    DAY = 864e5,
    now = d.live ? Date.now() : d.now,
    list = perDay(
      app.archive.filter((r) => !channel || String(r.channel).toLowerCase() === channel),
      now - 60 * DAY,
    );
  if (!list.length) return '';
  const marks = markersOf(d, list[0].day, now).filter((m) => m.kind === 'version'),
    name = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return [
    el('h2', null, 'Saved and lost, by day'),
    legend([
      ['check', 'Saved'],
      ['save', 'Lost between two checks'],
      ['gone', 'Gone before the first check'],
    ]),
    stacked(
      list.map((x) => ({
        label: name(x.day),
        tip: `${name(x.day)}: ${num(x.saved)} saved, ${num(x.lost)} lost, ${num(x.gone)} gone before the first check`,
        parts: { check: x.saved, save: x.lost, other: x.gone },
        mark: (marks.find((m) => m.from >= x.day && m.from < x.day + DAY) || {}).tip,
      })),
      ['check', 'save', 'other'],
      { from: list[0].day, to: list[list.length - 1].day + DAY, label: 'Parts saved and lost by day' },
    ),
    muted('Muted parts, by the day their stream ended. A purple edge: a new version.'),
  ];
}
