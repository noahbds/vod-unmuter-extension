// Dev page: the Story tab: the log told in about twenty sentences, each
// opening the lines it stands for.
import { storyOf } from '../../../dev/analysis/story.js';
import { later } from '../kit/graphs.js';
import { el, link, muted, num, plural, select, vodName, when } from '../kit/dev-ui.js';

const SPANS = { 3: 'Last 3 hours', 12: 'Last 12 hours', 24: 'Last 24 hours', 72: 'Last 3 days', 168: 'Last 7 days' },
  MOST = 40000;
let hours = '24';
const PLAIN = { log: 1, info: 1, warn: 1, error: 1, debug: 1 };
/** The Story tab: what happened, in words. */
export function storyTab(app) {
  const out = el('div', { id: 'story' }),
    pick = select({ 'aria-label': 'Time told' }, Object.entries(SPANS), hours),
    { d } = app;
  const nameOf = (key) => {
    const v = app.vodByKey.get(key);
    return v
      ? `${v.channel || 'VOD'}${v.title ? ` "${v.title.slice(0, 40)}${v.title.length > 40 ? '…' : ''}"` : ''}`
      : key;
  };
  const draw = () => {
    hours = pick.value;
    const to = d.live ? Date.now() : d.now,
      since = to - Number(hours) * 36e5;
    later(out, d.query({ since, limit: MOST }), (r) => {
      const lines = r.lines.concat(
        d.lines.concat(d.bg.filter((l) => l.level !== 'trace')).filter((l) => l.t >= since && PLAIN[l.level]),
      );
      const list = storyOf(lines, { nameOf, runs: d.runs.filter((x) => x.at >= since) });
      const open = (x) => () => (x.tab ? app.go(x.tab) : app.go('trace', x.filter));
      return [
        muted(
          `${num(lines.length)} lines, told in ${plural(list.length, 'sentence')}.${r.more ? ` Only the newest ${num(MOST)} traces of this time were read.` : ''}`,
        ),
        list.length
          ? el(
              'ol',
              { class: 'story' },
              list.map((x) =>
                el(
                  'li',
                  null,
                  el('span', { class: 't' }, `${when(x.from)}${x.to - x.from > 6e4 ? ` to ${when(x.to)}` : ''}`),
                  el(
                    'span',
                    null,
                    x.text,
                    x.bad ? el('b', { class: 'bad' }, `. ${x.bad}`) : '',
                    x.vods && x.vods.length
                      ? el(
                          'details',
                          null,
                          el('summary', null, 'Which'),
                          x.vods.map((k) =>
                            el(
                              'div',
                              null,
                              link(app.vodByKey.get(k) ? vodName(app.vodByKey.get(k)) : k, () => app.openVod(k)),
                            ),
                          ),
                        )
                      : null,
                  ),
                  el(
                    'span',
                    { class: 'row-actions' },
                    x.vod && app.vodByKey.get(x.vod) ? link('Open the VOD', () => app.openVod(x.vod)) : null,
                    x.lines || x.tab ? link(x.tab ? 'Show' : plural(x.lines, 'line'), open(x)) : null,
                  ),
                ),
              ),
            )
          : muted('Nothing happened in this time.'),
      ];
    });
  };
  pick.addEventListener('change', draw);
  draw();
  return { el: el('div', null, el('div', { class: 'filters' }, pick), out), refresh: draw };
}
