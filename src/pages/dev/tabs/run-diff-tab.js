// Dev page: two auto-save runs side by side.
import { runDiff } from '../../../dev/analysis/compare.js';
import { runsOf } from '../../../dev/analysis/findings/runs.js';
import { runKey, startedBy } from './runs-tab.js';
import { badge, el, link, long, muted, num, table, vodName, when } from '../kit/dev-ui.js';

/** `arg`: "<run> <run>". */
export function runDiffPage(app, arg) {
  const [ka, kb] = String(arg).split(' '),
    runs = runsOf(app.d).filter((r) => r.isRun),
    a = runs.find((r) => runKey(r) === ka),
    b = runs.find((r) => runKey(r) === kb),
    back = link('← All runs', () => app.go('runs'));
  if (!a || !b) return { el: el('div', null, back, muted("One of these runs isn't in this log any more.")) };
  const x = runDiff(a, b),
    fmt = (r, v) => (v === null ? '–' : r.kind === 'ms' ? (v ? long(v) : '0') : num(v));
  const change = (r) => {
    if (r.a === null || r.b === null || r.a === r.b) return '';
    const n = r.b - r.a;
    return `${n > 0 ? '+' : '−'}${r.kind === 'ms' ? long(Math.abs(n)) : num(Math.abs(n))}${r.a ? ` (${n > 0 ? '+' : '−'}${Math.round((100 * Math.abs(n)) / r.a)}%)` : ''}`;
  };
  const side = (p) =>
    !p
      ? el('span', { class: 'muted' }, 'not in this run')
      : p.ok
        ? `${num(p.saved)} of ${num(p.restorable)} saved, ${num(p.muted)} muted, ${long((p.awake || p).ms)}`
        : [badge('Failed', 'bad'), ` ${p.error || ''}`];
  const name = (r) => link(`${when(r.at)}, ${startedBy(r)}${r.ver ? `, ${r.ver}` : ''}`, () => app.openRun(runKey(r)));
  return {
    el: el(
      'div',
      { id: 'rundiff' },
      back,
      el('h2', null, 'Two runs side by side'),
      table(
        [
          ['', (r) => r.label],
          [name(a), (r) => fmt(r, r.a), 'num'],
          [name(b), (r) => fmt(r, r.b), 'num'],
          ['Change', change, 'num'],
        ],
        x.rows,
      ),
      el('h2', null, 'Their VODs'),
      x.vods.length
        ? table(
            [
              [
                'VOD',
                (v) => {
                  const k = app.vodByKey.get(v.vod);
                  return k ? link(vodName(k).slice(0, 60), () => app.openVod(v.vod)) : v.channel || v.vodId;
                },
              ],
              [when(a.at), (v) => side(v.a)],
              [when(b.at), (v) => side(v.b)],
            ],
            x.vods,
          )
        : muted('Neither saved anything.'),
      el('h2', null, 'Decisions that changed'),
      !x.known
        ? muted('Only the last 12 runs keep why each VOD was taken or left: one of these has lost it.')
        : x.decisions.length
          ? table(
              [
                ['Channel', (v) => v.channel || v.vodId],
                [when(a.at), (v) => v.a || 'not looked at'],
                [when(b.at), (v) => v.b || 'not looked at'],
              ],
              x.decisions,
            )
          : muted('The same for every VOD.'),
    ),
  };
}
