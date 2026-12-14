// Dev page: the Race tab. Twitch mutes a stream's parts minutes after its end,
// then deletes their originals: how fast each VOD was noticed, checked and
// saved, and how long the sound stays (src/dev/race.js).
import { median, raceOf, survival } from '../src/dev/race.js';
import { span as spanOf } from '../src/dev/findings.js';
import { sinceDots } from './dev-charts.js';
import { badge, bars, card, el, fill, legend, link, muted, num, plural, select, span, table, when } from './dev-ui.js';

const ROWS = 25;
let channel = '';
export function raceTab(app) {
  const box = el('div', { id: 'race' });
  const draw = () => {
    const all = raceOf(app.d), names = [...new Map(all.filter((x) => x.v.channel).map((x) => [x.v.channel.toLowerCase(), x.v.channel]))].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (channel && !names.some(([k]) => k === channel)) channel = '';
    const pick = select({ 'aria-label': 'Channel' }, [['', 'Every channel'], ...names], channel);
    pick.addEventListener('change', () => { channel = pick.value; draw(); });
    const list = channel ? all.filter((x) => x.v.channel && x.v.channel.toLowerCase() === channel) : all;
    const step = (k) => list.map((x) => x.steps[k]);
    const stat = (title, k, about) => { const n = step(k).filter((x) => x !== null).length; return card(title, n ? spanOf(median(step(k))) : '–', n ? `half of ${plural(n, 'VOD')}; 1 in 10 over ${spanOf(median(step(k), 0.9))}` : about); };
    const ages = survival(app.d, channel).filter((r) => r.vods);
    fill(box, el('div', { class: 'filters' }, pick),
      el('section', { class: 'cards' }, stat('Stream ended → muting seen', 'muted', 'no VOD seen'), stat('Muting seen → checked', 'check', 'no VOD seen'), stat('Checked → saved', 'save', 'no VOD saved'), stat('Stream ended → saved', 'total', 'no VOD saved'),
        card('Lost before saving', plural(list.reduce((n, x) => n + x.lost, 0), 'part'), 'there at one check, deleted at the next', list.some((x) => x.lost) ? 'bad' : 'good')),
      el('h2', null, 'How long Twitch keeps the sound'),
      ages.length ? [bars(ages.map((r) => ({ label: r.label, value: r.of ? (100 * r.left) / r.of : 0, text: `${Math.round((100 * r.left) / Math.max(1, r.of))}%` })), 100),
        muted('Muted parts still on Twitch, by time since the stream ended. Only VODs that were checked at that age count.'),
        table([['Since the end', (r) => r.label], ['VODs checked', (r) => num(r.vods), 'num'], ['Muted parts', (r) => num(r.of), 'num'], ['Still there', (r) => num(r.left), 'num'], ['VODs with all of it', (r) => num(r.whole), 'num'], ['VODs with none', (r) => num(r.none), 'num']], ages)] : muted('No check after a stream\'s end yet.'),
      el('h2', null, 'Each VOD'),
      list.length ? [legend([['other', 'Muting seen'], ['check', 'First check'], ['save', 'Last part saved']]),
        sinceDots(list.slice(0, ROWS).map((x) => ({ label: link(x.v.channel || x.v.vodId || 'VOD', () => (x.v.key ? app.openVod(x.v.key) : null), x.v.title), dots: [['other', x.liveMuted || !x.mutedFrom ? null : x.mutedAt, 'muting seen'], ['check', x.checkedAt, `first check, ${num(x.left)} of ${num(x.of)} parts still there`], ['save', x.savedAt, 'last part saved']].filter(([, t]) => t).map(([cls, t, what]) => ({ cls, ms: t - x.endedAt, tip: `${span(Math.max(0, t - x.endedAt))} after the end: ${what}` })) }))),
        muted(`Time since the stream ended${list.length > ROWS ? `, for the newest ${ROWS} of ${num(list.length)} VODs` : ''}.`),
        table([
          ['Channel', (x) => x.v.channel || ''], ['Ended', (x) => when(x.endedAt)],
          ['Muting seen after', (x) => (x.liveMuted ? 'while live' : x.mutedAt ? el('span', { 'data-tip': x.mutedFrom ? `It happened in the ${span(x.mutedAt - x.mutedFrom)} before` : 'Already muted at the first look' }, `${x.mutedFrom ? '' : 'under '}${span(Math.max(0, x.mutedAt - x.endedAt))}`) : ''), 'num'],
          ['Checked after', (x) => (x.checkedAt ? span(x.checkedAt - x.endedAt) : ''), 'num'], ['Still there then', (x) => (x.of ? `${num(x.left)} of ${num(x.of)}` : ''), 'num'],
          ['Saved after', (x) => (x.savedAt ? span(x.steps.total) : ''), 'num'], ['Saved', (x) => num(x.saved), 'num'], ['Lost', (x) => (x.lost ? badge(num(x.lost), 'bad') : ''), 'num'],
        ], list, { can: (x) => !!x.v.key, onrow: (x) => app.openVod(x.v.key) })] : muted('No stream\'s end was seen yet.'));
  };
  draw();
  return { el: box, refresh: draw };
}
