// Dev page: the Coverage tab: when the extension could work. A stream that
// ends in a hole is checked late, and that is when sound is lost.
import { calendar, coveredMs, stretchesOf, weekGrid } from '../../../dev/analysis/coverage.js';
import { span } from '../../../dev/analysis/findings/words.js';
import { wakes } from '../../../dev/analysis/inspect.js';
import { grid, later } from '../kit/graphs.js';
import { card, el, fill, legend, muted, num, plural, table, when } from '../kit/dev-ui.js';

const H = 36e5,
  DAY = 864e5,
  HOURS = Array.from({ length: 24 }, (_, i) => String(i)),
  DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** The Coverage tab: when the browser was awake to save. */
export function coverageTab(app) {
  const box = el('div', { id: 'coverage' });
  const draw = () => {
    const { d } = app,
      now = d.live ? Date.now() : d.now,
      all = stretchesOf(d, now);
    if (!all.length) {
      fill(box, muted('Nothing recorded yet: this fills by itself while the browser runs.'));
      return;
    }
    const from = all[0].from,
      ends = app.archive.filter((r) => r.endedAt >= from && r.endedAt <= now).map((r) => ({ at: r.endedAt, r }));
    const covered = coveredMs(all, from, now),
      of = now - from,
      holes = all
        .filter((x) => x.state !== 'on' && x.to - x.from > 20 * 6e4)
        .sort((a, b) => b.to - b.from - (a.to - a.from));
    const missed = ends.filter((e) => all.some((x) => x.state !== 'on' && e.at >= x.from && e.at < x.to)),
      inside = (x) => ends.filter((e) => e.at >= x.from && e.at < x.to);
    const open = (list) => {
      const e = list.find((x) => x.r.key);
      return e ? () => app.openVod(e.r.key) : null;
    };
    const names = (list) => list.map((e) => `${e.r.channel} ended ${when(e.at)}`).join(', ');
    const cell = (c) =>
      !c
        ? null
        : {
            share: c.known ? c.on : null,
            cls: `${c.known && c.on < 0.5 ? c.why : ''}${c.on > 0.6 ? ' over' : ''}`,
            text: c.ended.length ? String(c.ended.length) : '',
            onclick: open(c.ended),
            tip: `${when(c.from)} to ${new Date(c.from + H).toTimeString().slice(0, 5)}: ${c.known ? `${Math.round(100 * c.on)}% covered${c.why && c.on < 0.98 ? `, else ${c.why === 'closed' ? 'the browser was closed' : 'the computer was asleep'}` : ''}` : 'not recorded'}${c.ended.length ? `. ${names(c.ended)}` : ''}`,
          };
    const weeks = (now - from) / (7 * DAY),
      short = el('div', { id: 'wakes' });
    later(short, d.query({ limit: 60000, since: from, data: undefined }), (r) =>
      awake(app, r.lines.concat(d.lines, d.bg)),
    );
    fill(
      box,
      el(
        'section',
        { class: 'cards' },
        card(
          'Covered',
          `${Math.round((100 * covered) / of)}%`,
          `of the ${span(of)} recorded`,
          covered / of < 0.5 ? 'warn' : 'good',
        ),
        card(
          'Longest hole',
          holes.length ? span(holes[0].to - holes[0].from) : 'None',
          holes.length ? `${when(holes[0].from)}, ${holes[0].state === 'closed' ? 'browser closed' : 'asleep'}` : '',
        ),
        card(
          'Streams that ended in a hole',
          `${num(missed.length)} of ${num(ends.length)}`,
          'checked late: nothing ran then',
          missed.length ? 'warn' : 'good',
        ),
      ),
      el('h2', null, 'Hour by hour'),
      legend([
        ['check', 'Extension running'],
        ['empty', 'Asleep (or stopped by the browser)'],
        ['closed', 'Browser closed'],
      ]),
      grid(
        calendar(all, ends, now)
          .reverse()
          .map((row) => ({
            label: new Date(row.day).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
            cells: row.hours.map(cell),
          })),
        HOURS,
      ),
      muted(
        'The fuller the colour, the more of that hour was covered. A number: streams that ended in it (click it to open one). Outlined: not recorded.',
      ),
      el('h2', null, 'The usual week'),
      weeks < 1 ? muted(`Only ${span(of)} recorded so far: this says more after a week or two.`) : '',
      grid(
        weekGrid(all, ends, now).map((row, i) => ({
          label: DAYS[i],
          cells: row.map((c, h) => ({
            share: c.on,
            cls: c.on > 0.6 ? 'over' : '',
            text: c.ended ? String(c.ended) : '',
            tip: `${DAYS[i]} ${h}:00 to ${h + 1}:00: ${c.on === null ? 'not recorded' : `${Math.round(100 * c.on)}% covered`}, ${plural(c.ended, 'stream')} ended`,
          })),
        })),
        HOURS,
      ),
      holes.length
        ? [
            el('h2', null, 'The holes'),
            table(
              [
                ['From', (x) => when(x.from)],
                ['To', (x) => when(x.to)],
                ['For', (x) => span(x.to - x.from), 'num'],
                ['Why', (x) => (x.state === 'closed' ? 'Browser closed' : 'Computer asleep')],
                [
                  'Streams that ended in it',
                  (x) =>
                    inside(x)
                      .map((e) => e.r.channel)
                      .join(', '),
                ],
              ],
              holes.slice(0, 40).sort((a, b) => b.from - a.from),
            ),
          ]
        : '',
      short,
    );
  };
  draw();
  return { el: box, refresh: draw };
}

/** A closed computer wakes for seconds now and then: was it of any use? */
function awake(app, lines) {
  const list = wakes(app.d, lines);
  if (!list.length) return '';
  const used = list.filter((x) => x.requests || x.saved),
    all = list.reduce((n, x) => n + x.ms, 0);
  return [
    el('h2', null, 'Awake moments'),
    muted(
      `Awake ${plural(list.length, 'time')} between two sleeps, ${span(all)} in all. Something ran in ${num(used.length)} of them.`,
    ),
    table(
      [
        ['Awake at', (x) => when(x.from)],
        ['For', (x) => span(x.ms), 'num'],
        ['After sleeping', (x) => span(x.before), 'num'],
        ['Runs started', (x) => num(x.runs), 'num'],
        ['Requests', (x) => num(x.requests), 'num'],
        ['Parts saved', (x) => num(x.saved), 'num'],
        ['No time left for', (x) => (x.unfinished ? el('b', { class: 'bad' }, plural(x.unfinished, 'VOD')) : '')],
      ],
      list.slice(-80).reverse(),
      { onrow: (x) => app.go('trace', { since: x.from - 1000, until: x.to + 1000 }) },
    ),
  ];
}
