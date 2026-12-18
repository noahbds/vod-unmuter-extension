// Dev page: one channel: how long its sound stays, when it streams, how fast
// Twitch mutes it, and all its VODs, also those no longer in the log.
import { channels, KEEPS } from '../../../dev/analysis/findings/channels.js';
import { RESULTS } from '../../../dev/analysis/findings/vods.js';
import { span } from '../../../dev/analysis/findings/words.js';
import { deadlineOf, habits, survivalCurve, usualLife } from '../../../dev/analysis/lifespan.js';
import { columns } from '../kit/charts.js';
import { lineChart, logHours } from '../kit/graphs.js';
import { badge, card, el, fill, legend, link, muted, num, plural, table, when } from '../kit/dev-ui.js';

const H = 36e5,
  DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Whether two channel names are the same, case ignored. */
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

/** "Gone in about 2 h", from what happened to others. { text, level, why } */
export function deadlineWords(app, r, now) {
  const x = deadlineOf(r, app.archive, now);
  if (!x) return null;
  const why = `${x.from === 'channel' ? `${plural(x.vods, 'other VOD')} of this channel` : `${plural(x.vods, 'VOD')} of every channel (too few of this one)`} whose sound lasted this long`;
  if (!x.at)
    return {
      text: `Still there for ${span(Math.max(6e4, r.endedAt + x.seen * H - now))} or more`,
      level: '',
      why: `Most of ${why} still had it ${span(x.seen * H)} after the end, the latest that is known.`,
    };
  const left = x.at - now;
  return {
    text: left > 0 ? `Probably gone in ${span(left)}` : 'Could go at any moment',
    level: left < 3 * H ? 'bad' : left < 24 * H ? 'warn' : '',
    why: `Half of ${why} had lost it ${span(x.hours * H)} after the end.`,
  };
}

/** How much is still there, by hours since the end. lines: [{ cls, name, records }] */
export function lifeChart(lines) {
  const x = logHours(),
    series = lines
      .map((l) => ({
        cls: l.cls,
        name: l.name,
        step: true,
        dots: false,
        points: survivalCurve(l.records)
          .filter((p) => p.h <= 336)
          .map((p) => ({
            x: x.at(p.h),
            y: p.share,
            tip: `${l.name}, ${span(p.h * H)} after the end: ${Math.round(100 * p.share)}% still there (${plural(p.vods, 'VOD')} followed that long)`,
          })),
      }))
      .filter((s) => s.points.length);
  if (!series.length) return null;
  return [
    series.length > 1 ? legend(series.map((s) => [s.cls, s.name])) : '',
    lineChart(series, {
      x: { from: 0, to: 1, ticks: x.ticks.map(([h, t]) => [x.at(h), t]) },
      y: { most: 1, fmt: (v) => `${Math.round(100 * v)}%` },
      label: 'Muted sound still on Twitch, by time since the stream ended',
    }),
  ];
}

/** A channel's page: its VODs and how long their muted parts lasted. */
export function channelPage(app, login) {
  const box = el('div', { id: 'channel' });
  const draw = () => {
    const { d } = app,
      c = channels(d).find((x) => same(x.login, login)),
      own = app.archive.filter((r) => same(r.channel, login)),
      others = app.archive.filter((r) => !same(r.channel, login));
    if (!c && !own.length) {
      fill(
        box,
        link('← All channels', () => app.go('channels')),
        muted('Nothing is known about this channel.'),
      );
      return;
    }
    const h = habits(own),
      life = usualLife(own),
      mute = h.muteMs[Math.floor((h.muteMs.length - 1) / 2)],
      sum = (k) => own.reduce((n, r) => n + r[k], 0);
    const hour = (title, list) =>
      columns(
        title,
        list.map((n, i) => ({ label: `${i}:00`, value: n || null })),
        (n) => plural(n, 'stream'),
        false,
      );
    const chart = lifeChart([
      { cls: 'check', name: c ? c.name : login, records: own },
      { cls: 'other', name: 'Every other channel', records: others },
    ]);
    fill(
      box,
      el(
        'div',
        { class: 'detail-head' },
        link('← All channels', () => app.go('channels')),
        el('h2', null, c ? c.name : login),
        c ? badge(KEEPS[c.keeps], { none: 'bad', short: 'warn', long: 'good' }[c.keeps]) : null,
      ),
      el(
        'section',
        { class: 'cards' },
        card(
          'VODs known',
          num(own.length),
          own.length
            ? `since ${new Date(Math.min(...own.map((r) => r.endedAt || r.last || Infinity))).toLocaleDateString('en-GB')}`
            : '',
        ),
        card(
          'Half its sound is gone after',
          life ? (life.hours === Infinity ? `Over ${span(life.seen * H)}` : span(life.hours * H)) : 'Not known yet',
          life
            ? `from ${plural(life.vods, 'VOD')}${life.hours === Infinity ? ', not looked at for longer' : ''}`
            : 'at least 3 checked VODs are needed',
        ),
        card(
          'Muted after the end',
          mute === undefined ? 'Not seen' : span(mute),
          h.muteMs.length
            ? `half of ${plural(h.muteMs.length, 'VOD')}, ${span(h.muteMs[0])} to ${span(h.muteMs[h.muteMs.length - 1])}`
            : '',
        ),
        card('Saved', plural(sum('saved'), 'part'), `of ${num(sum('muted'))} muted`),
        card('Gone before the first look', plural(sum('goneFirst'), 'part'), '', sum('goneFirst') ? 'warn' : ''),
        card('Lost between two looks', plural(sum('lost'), 'part'), '', sum('lost') ? 'bad' : ''),
      ),
      el('h2', null, 'How long its sound stays'),
      chart || muted("No look after a stream's end yet."),
      chart
        ? muted(
            'Share of the muted parts Twitch still had. Each VOD counts until its last check. Few VODs make big steps.',
          )
        : '',
      h.days.some(Boolean)
        ? [
            el('h2', null, 'When it streams'),
            el(
              'div',
              { class: 'multiples' },
              hour('Starts at', h.starts),
              hour('Ends at', h.ends),
              columns(
                'Day',
                h.days.map((n, i) => ({ label: DAYS[i], value: n || null })),
                (n) => plural(n, 'stream'),
                false,
              ),
            ),
          ]
        : '',
      el('h2', null, 'Its VODs'),
      table(
        [
          ['Ended', (r) => when(r.endedAt || r.last)],
          ['Title', (r) => r.title, 'title'],
          [
            'Result',
            (r) => {
              const v = app.vods.find((x) => x.vodId === r.vodId);
              return v ? RESULTS[v.result] : 'No longer in the log';
            },
          ],
          ['Muted', (r) => num(r.muted), 'num'],
          ['Saved', (r) => num(r.saved), 'num'],
          ['Gone before the first look', (r) => num(r.goneFirst), 'num'],
          ['Lost', (r) => (r.lost ? badge(num(r.lost), 'bad') : ''), 'num'],
          [
            'First look after',
            (r) => (r.looks.length && r.endedAt && r.looks[0].at > r.endedAt ? span(r.looks[0].at - r.endedAt) : ''),
            'num',
          ],
          [
            'Last look',
            (r) => {
              const l = r.looks[r.looks.length - 1];
              return l ? `${num(l.left)} of ${num(l.of)} left` : '';
            },
            'num',
          ],
        ],
        own,
        { can: (r) => !!r.key, onrow: (r) => app.openVod(r.key) },
      ),
    );
  };
  draw();
  return { el: box, refresh: draw, live: true };
}
