// Dev page: "What was happening then?": a moment, seen from every part of
// the extension at once.
import { LANES } from '../../../dev/analysis/contexts.js';
import { severity } from '../../../dev/analysis/signals.js';
import { stretchesOf } from '../../../dev/analysis/coverage.js';
import { lanes } from '../kit/charts.js';
import { later } from '../kit/graphs.js';
import { traceList } from './log-and-trace-tab.js';
import { noteOn } from '../data/notes.js';
import { el, link, muted, plural, select, when } from '../kit/dev-ui.js';

let around = '10';
/** A moment's page: everything around a time. */
export function momentPage(app, arg) {
  const t = Number(arg),
    out = el('div'),
    pick = select(
      { 'aria-label': 'How long before and after' },
      [
        ['2', '2 s before and after'],
        ['10', '10 s before and after'],
        ['60', '1 min before and after'],
        ['600', '10 min before and after'],
      ],
      around,
    ),
    list = traceList(app, 'Lines of this moment');
  const draw = () => {
    around = pick.value;
    const ms = Number(around) * 1000,
      from = t - ms,
      to = t + ms,
      { d } = app,
      off = stretchesOf(d, d.live ? Date.now() : d.now).find((x) => x.state !== 'on' && x.from <= t && x.to >= t);
    later(out, d.query({ since: from, until: to + 1, limit: 5000 }), (r) => {
      const seen = new Set(),
        key = (l) => `${l.t}|${l.where}|${l.text}`,
        lines = r.lines
          .concat(d.lines, d.bg)
          .filter((l) => l.t >= from && l.t <= to && !seen.has(key(l)) && seen.add(key(l)))
          .sort((a, b) => b.t - a.t);
      const names = Object.fromEntries(LANES),
        rows = [...new Set(lines.map((l) => l.where))].sort().map((w) => ({
          label: names[w] || w,
          bars: lines
            .filter((l) => l.where === w)
            .slice(0, 400)
            .map((l) => ({
              cls: severity(l) === 'bad' ? 'badbar' : 'check thin',
              from: l.t,
              to: l.t + 1,
              tip: `${when(l.t)}.${String(l.t % 1000).padStart(3, '0')} ${l.stage || l.level}: ${String(l.text).slice(0, 160)}`,
            })),
        }));
      const vods = [...new Set(lines.map((l) => l.vod).filter(Boolean))],
        runs = [...new Set(lines.map((l) => l.run).filter(Boolean))];
      setTimeout(() => list.set(lines), 0);
      return [
        off
          ? el(
              'div',
              { class: 'notice info' },
              `${off.state === 'closed' ? 'The browser was closed' : 'The computer was asleep'} from ${when(off.from)} to ${when(off.to)}.`,
            )
          : '',
        el(
          'p',
          null,
          `${plural(lines.length, 'line')} from ${plural(rows.length, 'place')}. `,
          vods.slice(0, 6).map((v) => [link((app.vodByKey.get(v) || {}).channel || v, () => app.openVod(v)), ' ']),
          runs.slice(0, 4).map((x) => [link(`run ${x}`, () => app.openRun(x)), ' ']),
        ),
        rows.length
          ? lanes(rows, { from, to, clock: true, marks: [{ at: t, tip: 'The moment asked about' }] })
          : muted('Nothing was noted then.'),
      ];
    });
  };
  pick.addEventListener('change', draw);
  const box = el(
    'div',
    { id: 'moment' },
    el(
      'div',
      { class: 'detail-head' },
      el('h2', null, `Around ${when(t)}`),
      pick,
      link('Export it', () =>
        app.exportOnly({ from: t - Number(around) * 1000, to: t + Number(around) * 1000, title: `Around ${when(t)}` }),
      ),
      noteOn(app, { kind: 'time', t, title: `At ${when(t)}` }),
    ),
    out,
    list.el,
  );
  draw();
  return { el: box };
}
