// Dev page: the Requests tab: what Twitch answered over time, and which
// requests were worth making.
import { answersByHour, successGrid, wasteOf } from '../../../dev/analysis/waste.js';
import { clockTicks, grid, markersOf, stacked } from '../kit/graphs.js';
import { card, el, fill, legend, muted, num, plural, qualityName, select, table, when } from '../kit/dev-ui.js';

/** A share as a percentage: "under 1%" when small. */
const pct = (x) => (x === 0 ? '0%' : x < 0.01 ? 'under 1%' : `${Math.round(100 * x)}%`);
const VIEWS = {
  file: 'Each file name',
  quality: 'Quality',
  name: 'Original or "-unmuted"',
  container: 'MP4 or TS',
  age: 'Age of the VOD',
  channel: 'Channel',
};
let state = { by: 'file', channel: '', container: '' };
/** A file kind's name, with the quality as the player names it. */
const fileName = (n) => {
  const [q, ...s] = n.split(' ');
  return [qualityName(q), ...s].join(' ');
};

/** The Requests tab. */
export function requestsTab(app) {
  const box = el('div', { id: 'requests' });
  const draw = () => {
    const { d } = app,
      hours = answersByHour(d.stats),
      marks = hours.length
        ? markersOf(d, hours[0].t, hours[hours.length - 1].to).filter((m) => m.kind === 'version')
        : [];
    const names = [
      ...new Set(d.stats.filter((s) => s.channel && Object.keys(s.files || {}).length).map((s) => s.channel)),
    ].sort();
    const want = (s) => !state.channel || s.channel === state.channel,
      w = wasteOf(d.stats, want),
      g = successGrid(d.stats, want),
      rows = w.by[state.by];
    const pick = (key, label, options) => {
      const s = select({ 'aria-label': label }, options, state[key]);
      s.addEventListener('change', () => {
        state = Object.assign({}, state, { [key]: s.value });
        draw();
      });
      return s;
    };
    const tick = hours.length
      ? clockTicks(hours[0].t, hours[hours.length - 1].to, 6).length > 1
        ? (t) =>
            new Date(t).toLocaleString(
              'en-GB',
              hours.length > 30
                ? { day: 'numeric', month: 'short', hour: '2-digit' }
                : { hour: '2-digit', minute: '2-digit' },
            )
        : when
      : when;
    fill(
      box,
      el('h2', null, 'What Twitch answered'),
      hours.length
        ? [
            legend([
              ['check', 'Found (200)'],
              ['gone', 'Deleted (403, 404)'],
              ['warnbar', 'Busy (429, 5xx)'],
              ['badbar', 'Network errors'],
            ]),
            stacked(
              hours.map((x) => ({
                label: tick(x.t),
                tip: `${when(x.t)}: ${num(x.found)} found, ${num(x.gone)} deleted, ${num(x.busy)} busy, ${num(x.error)} network errors`,
                parts: { check: x.found, other: x.gone, warnbar: x.busy, badbar: x.error },
                mark: (marks.find((m) => m.from >= x.t && m.from < x.to) || {}).tip,
                onclick:
                  x.found + x.gone + x.busy + x.error
                    ? () =>
                        app.go(
                          'trace',
                          Object.assign(
                            { since: x.t, until: x.to, stages: ['request'] },
                            x.busy + x.error ? { status: 'bad' } : null,
                          ),
                        )
                    : null,
              })),
              ['check', 'other', 'warnbar', 'badbar'],
              { from: hours[0].t, to: hours[hours.length - 1].to, label: 'Answers over time' },
            ),
            muted('A column opens its requests (only the bad ones, when it has some). A purple edge: a new version.'),
          ]
        : muted('No request in this log.'),
      el('h2', null, 'Which requests are worth making'),
      el('div', { class: 'filters' }, pick('channel', 'Channel', [['', 'Every channel'], ...names.map((n) => [n, n])])),
      w.asked
        ? [
            el(
              'section',
              { class: 'cards' },
              card('Files asked for', num(w.asked), 'checks and saves with an answer'),
              card('Found', pct(w.found / w.asked), `${num(w.asked - w.found)} requests said "deleted"`),
              card(
                'Never found',
                w.never.length ? plural(w.never.length, 'file name') : 'None',
                w.never.map((x) => `${fileName(x.name)} (${num(x.asked)} asked)`).join(', ') ||
                  'every name was found at least once',
                w.never.length ? 'warn' : 'good',
              ),
            ),
            el('h2', null, 'Found, by file and age of the VOD'),
            grid(
              g.rows.map((r) => ({
                label: fileName(r.name),
                cells: r.cells.map((c) =>
                  c
                    ? {
                        share: c.found / c.asked,
                        cls: c.found / c.asked > 0.6 ? 'over' : '',
                        text: pct(c.found / c.asked),
                        tip: `${num(c.found)} found of ${num(c.asked)} asked`,
                      }
                    : { share: null, tip: 'Never asked' },
                ),
              })),
              g.ages,
              { wide: true },
            ),
            muted('The share of requests that found the file. Outlined: never asked at that age.'),
            el('h2', null, 'Wasted the most'),
            el('div', { class: 'filters' }, 'By', pick('by', 'Grouped by', Object.entries(VIEWS))),
            table(
              [
                [
                  VIEWS[state.by],
                  (r) =>
                    state.by === 'file' ? fileName(r.name) : state.by === 'quality' ? qualityName(r.name) : r.name,
                ],
                ['Asked', (r) => num(r.asked), 'num'],
                ['Found', (r) => num(r.found), 'num'],
                ['Found, %', (r) => pct(r.share), 'num'],
                ['Said "deleted"', (r) => num(r.asked - r.found), 'num'],
                ['VODs', (r) => num(r.vods), 'num'],
              ],
              rows
                .slice()
                .sort((a, b) => b.asked - b.found - (a.asked - a.found))
                .slice(0, 60),
            ),
          ]
        : muted('No check with an answer.'),
    );
  };
  draw();
  return { el: box, refresh: draw };
}
