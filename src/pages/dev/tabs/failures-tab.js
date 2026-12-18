// Dev page: the Failures tab: problems over time, each distinct error once,
// and what the failed ones have in common (src/dev/analysis/failures.js).
import { findings, RULES } from '../../../dev/analysis/findings/rules.js';
import { ASKED, errorGroups, justBefore, outcomes, sharedTraits } from '../../../dev/analysis/failures.js';
import { lanes } from '../kit/charts.js';
import { later, markersOf } from '../kit/graphs.js';
import { el, fill, link, muted, num, plural, qualityName, select, table, when } from '../kit/dev-ui.js';

const DAY = 864e5,
  MOST = 100000;
let kind = 'parts';

/**
 * When each rule found something: every time it did, as far as the summaries
 * keep them, not only the last.
 */
function timesOf(d) {
  const out = new Map(),
    add = (id, t, text, vod) => {
      if (!t) return;
      if (!out.has(id)) out.set(id, []);
      out.get(id).push({ t, text, vod });
    };
  const EACH = {
    hang: (s) => s.slow.map((x) => [x.t, `a request took ${Math.round(x.ms / 1000)} s`]),
    'player-error': (s) => (s.playerErrors || []).map((x) => [x.t, x.message]),
    'encoder-restart': (s) => (s.restarts || []).map((x) => [x.t, x.why || x.kind]),
    'auto-failed': (s) => s.auto.filter((a) => !a.ok).map((a) => [a.t, a.error]),
    crash: (s) => s.crashes.map((c) => [c.t, c.text]),
    unanswered: (s) => (s.messages || []).map((m) => [m.t, `${m.what}: ${m.outcome}`]),
  };
  for (const s of d.stats)
    for (const [id, f] of Object.entries(EACH)) for (const [t, text] of f(s)) add(id, t, text, s.vod);
  for (const f of findings(d)) if (!out.has(f.rule)) add(f.rule, f.at, f.text, f.vod);
  for (const f of findings(d))
    if (!EACH[f.rule] && out.get(f.rule) && !out.get(f.rule).some((x) => x.t === f.at && x.vod === f.vod))
      add(f.rule, f.at, f.text, f.vod);
  return out;
}
/** Failures over time. */
export function overTime(app) {
  const { d } = app,
    by = timesOf(d),
    all = [...by.values()].flat();
  if (!all.length) return muted('No problem in this log.');
  const now = d.live ? Date.now() : d.now,
    from = Math.max(now - 14 * DAY, Math.min(...all.map((x) => x.t))),
    wide = Math.max(6e4, now - from),
    open = (id, x) => () => {
      if (x.vod && app.vodByKey.has(x.vod)) app.openVod(x.vod);
      else app.go('trace', { since: x.t - 10000, until: x.t + 10000 });
    };
  const rows = RULES.filter((r) => by.has(r.id))
    .map((r) => ({
      label: [r.title, el('span', { class: 'muted' }, plural(by.get(r.id).length, 'time'))],
      bars: by
        .get(r.id)
        .filter((x) => x.t >= from)
        .map((x) => ({
          cls: 'save dotbar',
          from: x.t - wide / 500,
          to: x.t + wide / 500,
          tip: `${when(x.t)}: ${String(x.text).slice(0, 160)}`,
          onclick: open(r.id, x),
        })),
    }))
    .filter((r) => r.bars.length);
  return [
    lanes(rows, {
      from: from - wide / 100,
      to: now,
      clock: true,
      marks: markersOf(d, from, now)
        .filter((m) => m.kind === 'version')
        .map((m) => ({ at: m.from, tip: m.tip })),
    }),
    muted('Each mark is one time, and opens what happened then. A line across: the first time a new version was seen.'),
  ];
}

/** The Failures tab. */
export function failuresTab(app) {
  const { d } = app,
    errors = el('div', { id: 'errorGroups' }),
    shared = el('div', { id: 'shared' });
  const events = [
    ...markersOf(d, 0, Infinity).map((m) => ({
      t: m.kind === 'asleep' ? m.to : m.from,
      text:
        m.kind === 'asleep'
          ? 'the computer woke up'
          : m.tip.replace(/^First seen: /, '').replace(/ started .*/, ' started'),
    })),
  ];
  later(
    errors,
    d.query({ problems: true, limit: MOST }).then(async (r) =>
      r.lines.concat(
        d.lines.filter((l) => l.level === 'warn' || l.level === 'error'),
        d.bg.filter((l) => l.level === 'warn' || l.level === 'error'),
      ),
    ),
    (lines) => {
      const list = errorGroups(lines);
      return list.length
        ? [
            table(
              [
                ['Times', (x) => num(x.n), 'num'],
                ['Stage', (x) => x.stage || x.level],
                ['What', (x) => el('span', { title: x.example.text }, x.pattern), 'title'],
                ['VODs', (x) => num(x.vods.length), 'num'],
                ['First', (x) => when(x.first)],
                ['Just before it', (x) => justBefore(x.first, events)],
                ['Last', (x) => when(x.last)],
                ['Versions', (x) => x.versions.join(', ')],
              ],
              list.slice(0, 200),
              { onrow: (x) => app.go('trace', { since: x.last - 10000, until: x.last + 10000 }) },
            ),
            muted(
              'A row opens what happened around the last one. "Just before it": what changed last, at most a day before the first one.',
            ),
          ]
        : muted('No failure in this log.');
    },
  );
  const pick = select({ 'aria-label': 'What went wrong' }, Object.entries(ASKED), kind);
  const about = new Map(
    d.stats
      .filter((s) => s.vod)
      .map((s) => {
        const v = app.vodByKey.get(s.vod) || {};
        return [s.vod, { channel: v.channel || s.channel, container: s.container, endedAt: v.endedAt || s.endedAt }];
      }),
  );
  const read = () =>
    later(shared, d.query({ stages: [kind === 'requests' ? 'request' : 'check'], limit: MOST }), (r) => {
      const x = sharedTraits(outcomes(r.lines, kind, (vod) => about.get(vod))),
        share = (n) => `${(100 * n).toFixed(n && n < 0.1 ? 1 : 0)}%`;
      if (!x.bad) return muted('None in this log.');
      return [
        el('p', null, `${num(x.bad)} of ${num(x.all)} (${share(x.bad / x.all)}).`),
        x.rows.length
          ? [
              table(
                [
                  ['Trait', (y) => y.trait],
                  ['Value', (y) => (y.trait === 'Quality' ? qualityName(y.value) : y.value)],
                  ['Of them', (y) => num(y.n), 'num'],
                  [kind === 'requests' ? 'Failed' : 'Deleted', (y) => num(y.bad), 'num'],
                  ['Share', (y) => el('b', { class: y.share > y.usual ? 'bad' : null }, share(y.share)), 'num'],
                  ['Share of the others', (y) => share(y.usual), 'num'],
                ],
                x.rows.slice(0, 25),
              ),
              muted(
                'What explains the most comes first. Two traits can stand for the same thing: one long VOD gives its channel, its hour and its container at once.',
              ),
            ]
          : muted('Nothing sets the failed ones apart.'),
      ];
    });
  pick.addEventListener('change', () => {
    kind = pick.value;
    read();
  });
  read();
  const time = el('div');
  fill(time, overTime(app));
  return {
    el: el(
      'div',
      { id: 'failures' },
      el('h2', null, 'Problems over time'),
      time,
      el('h2', null, 'What do they share?'),
      el('div', { class: 'filters' }, pick),
      shared,
      el('h2', null, 'Each distinct failure'),
      errors,
      el(
        'p',
        null,
        link('Every failed line', () => app.go('trace', { problems: true })),
      ),
    ),
  };
}
