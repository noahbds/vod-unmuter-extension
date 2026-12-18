// Dev page: the Sound tab: every join worth hearing in one list, and the
// parts tested at random after each compression.
import { suspiciousJoins } from '../../../dev/analysis/contexts.js';
import { devAsk } from '../data/data.js';
import { playable } from './vods-tab.js';
import { badge, card, el, fill, link, muted, num, plural, table, vodName, when } from '../kit/dev-ui.js';

let kind = '',
  at = 0;
/** The Sound tab. */
export function soundTab(app) {
  const { d } = app,
    box = el('div', { id: 'joins' }),
    all = suspiciousJoins(d),
    tests = d.stats
      .flatMap((s) => (s.sounds || []).map((x) => Object.assign({ vod: s.vod }, x)))
      .sort((a, b) => b.t - a.t);
  const name = (vod) => {
    const v = app.vodByKey.get(vod);
    return v ? vodName(v) : vod;
  };
  const kindOf = (j) =>
    /missing|repeated/.test(j.why) ? 'Missing or repeated time' : j.why[0].toUpperCase() + j.why.slice(1);
  const player = el('div', { class: 'detail', hidden: '' });
  let list = [],
    alive = 0;
  const play = async (i) => {
    const j = list[i],
      mine = ++alive,
      out = el('div', { class: 'player' });
    if (!j) return;
    at = i;
    draw();
    player.hidden = false;
    const whole = /decoded|silent$/.test(j.why) && !/short/.test(j.why);
    fill(
      player,
      el(
        'div',
        { class: 'detail-head' },
        el(
          'b',
          null,
          `${num(i + 1)} of ${num(list.length)}: ${name(j.vod)}, ${whole ? `part ${j.num}` : `where part ${j.num - 1} meets part ${j.num}`}`,
        ),
        badge(j.why, 'warn'),
      ),
      el(
        'div',
        { class: 'row-actions' },
        el('button', { type: 'button', disabled: i ? null : '', onclick: () => play(i - 1) }, 'Before'),
        el('button', { type: 'button', disabled: i < list.length - 1 ? null : '', onclick: () => play(i + 1) }, 'Next'),
        link('Open the VOD', () => app.openVod(j.vod)),
        link('Close', () => {
          alive++;
          player.hidden = true;
        }),
      ),
      out,
    );
    if (!d.live) {
      out.append(muted('An export has no sound: only this browser can play it.'));
      return;
    }
    out.append(muted('Reading…'));
    try {
      const r = await devAsk(
        Object.assign({ act: 'part', vod: j.vod }, whole ? { num: j.num } : { num: j.num - 1, join: true }),
      );
      if (mine === alive) {
        out.replaceChildren();
        playable(out, r);
      }
    } catch (e) {
      if (mine === alive) out.replaceChildren(muted(`It can't be played: ${e.message}`));
    }
  };
  const table1 = el('div');
  const draw = () => {
    const kinds = [...new Set(all.map(kindOf))];
    if (kind && !kinds.includes(kind)) kind = '';
    list = all.filter((j) => !kind || kindOf(j) === kind);
    fill(
      table1,
      kinds.length > 1
        ? el(
            'div',
            { class: 'chips' },
            ['', ...kinds].map((k) =>
              el(
                'button',
                {
                  type: 'button',
                  class: `chip${kind === k ? ' on' : ''}`,
                  'aria-pressed': String(kind === k),
                  onclick: () => {
                    kind = k;
                    at = 0;
                    draw();
                  },
                },
                `${k || 'All'} ${num(all.filter((j) => !k || kindOf(j) === k).length)}`,
              ),
            ),
          )
        : '',
      list.length
        ? table(
            [
              ['', (j) => (list.indexOf(j) === at && !player.hidden ? '▸' : '')],
              ['VOD', (j) => name(j.vod), 'title'],
              ['Part', (j) => num(j.num), 'num'],
              ['What', (j) => j.why],
              ['Joins with it', (j) => (j.share === null ? '' : `${(100 * j.share).toFixed(1)}%`), 'num'],
              ['The same away from joins', (j) => (j.usual === null ? '' : `${(100 * j.usual).toFixed(1)}%`), 'num'],
              ['Checked', (j) => when(j.at)],
            ],
            list.slice(0, 500),
            { onrow: (j) => play(list.indexOf(j)) },
          )
        : muted(
            'None found. They come from "Check the saved sound" on a VOD\'s page, and from the tests after each compression.',
          ),
    );
  };
  draw();
  const bad = tests.filter((t) => t.unreadable.length || t.silent.length || t.gaps.length),
    tried = tests.reduce((n, t) => n + t.tested, 0);
  fill(
    box,
    el(
      'section',
      { class: 'cards' },
      card(
        'Joins worth hearing',
        num(all.length),
        `in ${plural(new Set(all.map((j) => j.vod)).size, 'VOD')}`,
        all.length ? 'warn' : 'good',
      ),
      card('Tested at random', plural(tried, 'part'), `after ${plural(tests.length, 'compression')}`),
      card(
        'Failed the test',
        num(bad.length),
        tests.length ? '' : 'none tested yet',
        bad.length ? 'bad' : tests.length ? 'good' : '',
      ),
    ),
    el('h2', null, 'Joins worth hearing'),
    muted('A short silence only means something when it is clearly more common at the joins than away from them.'),
    player,
    table1,
    el('h2', null, 'Tests after each compression'),
    tests.length
      ? table(
          [
            ['When', (t) => when(t.t)],
            ['VOD', (t) => name(t.vod), 'title'],
            ['Parts tested', (t) => (t.sample || []).join(', ')],
            ["Can't be decoded", (t) => t.unreadable.join(', ')],
            ['Silent', (t) => t.silent.join(', ')],
            ['Missing or repeated time', (t) => t.gaps.map((g) => `${g.num} (${g.ms} ms)`).join(', ')],
            ['Short silence at the join', (t) => `${num(t.holes.length)} of ${num(t.joins)}`, 'num'],
            [
              '',
              (t) =>
                badge(
                  t.unreadable.length || t.silent.length || t.gaps.length ? 'Problem' : 'Good',
                  t.unreadable.length || t.silent.length || t.gaps.length ? 'bad' : 'good',
                ),
            ],
          ],
          tests.slice(0, 100),
          { onrow: (t) => app.openVod(t.vod), can: (t) => app.vodByKey.has(t.vod) },
        )
      : muted('None yet: a few parts of each VOD are tested once it is compressed.'),
  );
  return { el: box };
}
