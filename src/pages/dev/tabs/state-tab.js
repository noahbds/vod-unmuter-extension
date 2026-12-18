// Dev page: the State tab. What the extension holds at this moment, which no
// log says: its alarms, its locks, the Twitch tabs and every copy of its code
// in them, and the background's own life.
import { badge, card, el, fill, link, muted, num, plural, size, span, table, when } from '../kit/dev-ui.js';
import { sleepsOf } from '../../../dev/analysis/findings/runs.js';
import { asleepMs } from '../../../dev/analysis/sleep.js';
import { secondCopy, twitchsOwn } from '../../../dev/analysis/contexts.js';
import { backgroundState, devAsk, session } from '../data/data.js';
import { lanes } from '../kit/charts.js';
import { stepTable } from './compress-tab.js';
import { confirmBox } from '../../page-parts/confirm-box.js';
import { api } from '../../page-parts/background-request.js';

const ALARMS = {
  'vu-autosave': 'Auto-save run',
  'vu-end-watch': 'Looks for streams that just ended',
  'vu-own-tab-close': "Closes the extension's own tab",
  'vu-dev-faults': 'Ends the failure switches',
};
const EVERY_MS = 2000;
/** As noted (dev/collect/background/background-tools.js), here without the sleep */
const LATE_MS = 60000;

/** - (Once it's on the page: it reads again as long as it's shown.) */
export function stateTab(app) {
  const { d } = app;
  const now = el('div'),
    life = el('div');
  let b = null,
    p = null,
    problem = '',
    timer = null,
    box = null;
  const drawNow = () =>
    fill(
      now,
      heldView(app, b, p, {
        t: Date.now(),
        problem,
        buttons: (h, t) =>
          el(
            'div',
            { class: 'filters' },
            el(
              'button',
              {
                type: 'button',
                disabled: h.ownTab === null ? '' : null,
                title: 'What it was doing is tried again in the next run',
                onclick: closeOwn,
              },
              "Close the extension's own tab",
            ),
            el(
              'button',
              {
                type: 'button',
                disabled: h.autoBusyUntil > t || h.autoQueued ? null : '',
                title: 'When a run is gone but the next ones are still skipped',
                onclick: unlock,
              },
              'Forget the run lock',
            ),
          ),
      }),
    );
  const closeOwn = async () => {
    if (
      !(await confirmBox({
        title: "Close the extension's own tab?",
        text: 'A run or a compression going on in it stops. Saved sound stays, and the next run takes the rest.',
        button: 'Close the tab',
      }))
    )
      return;
    await api.tabs.remove(b.held.ownTab).catch(() => {});
    read();
  };
  const unlock = async () => {
    if (
      !(await confirmBox({
        title: 'Forget the run lock?',
        text: 'The next run starts even if one is still going in a tab. Only do this when a run is stuck.',
        button: 'Forget it',
      }))
    )
      return;
    await session.set({ autoBusyUntil: 0, autoQueued: false, autoTab: null });
    read();
  };
  const read = async () => {
    clearTimeout(timer);
    b = await backgroundState();
    try {
      p = await devAsk({ act: 'state' }, { open: false, quiet: true });
      problem = '';
    } catch (e) {
      p = null;
      problem = e.message;
    }
    drawNow();
    drawLife();
    if (box.isConnected) timer = setTimeout(again, EVERY_MS);
  };
  const again = () => {
    if (!box.isConnected) return;
    if (document.hidden) timer = setTimeout(again, EVERY_MS);
    else read();
  };
  const drawLife = () => {
    const x = d.life || {},
      sleeps = sleepsOf(d),
      starts = x.starts || [],
      to = d.live ? Date.now() : d.now,
      from = to - 24 * 36e5,
      recent = starts.filter((s) => s.at > from);
    const late = Object.entries(x.alarms || {})
      .flatMap(([name, a]) =>
        (a.late || []).map((l) => Object.assign({ name }, l, { ms: l.ms - asleepMs(sleeps, l.at - l.ms, l.at) })),
      )
      .filter((l) => l.ms > LATE_MS)
      .sort((a, c) => c.at - a.at);
    fill(
      life,
      el('h2', null, "The background's life"),
      el(
        'p',
        { class: 'muted' },
        'The browser stops the background when it has nothing to do, and starts it again for an alarm or a message. That is normal.',
      ),
      recent.length
        ? [
            lanes(
              [
                {
                  label: 'Started',
                  bars: recent.map((s) => ({
                    cls: 'instant',
                    from: s.at,
                    to: s.at + 1,
                    tip: `${when(s.at)}${s.browser ? ', with the browser or a reload' : ''}`,
                  })),
                },
              ],
              { from, to, clock: true },
            ),
            muted(`${plural(recent.length, 'start')} in 24 hours.`),
          ]
        : muted('No start recorded yet.'),
      late.length
        ? [
            el('h2', null, 'Alarms that rang late'),
            table(
              [
                ['When', (l) => when(l.at)],
                ['Alarm', (l) => ALARMS[l.name] || l.name],
                ['Late by', (l) => span(l.ms), 'num'],
              ],
              late.slice(0, 50),
            ),
          ]
        : '',
    );
  };
  const then =
    !d.live && d.liveState && d.liveState.background
      ? el(
          'div',
          null,
          muted(`What was running when this export was made, ${when(d.liveState.at)}.`),
          ...heldView(app, d.liveState.background, d.liveState.page, { t: d.liveState.at })
            .flat(Infinity)
            .filter(Boolean),
        )
      : muted("This export doesn't hold what was running at that moment, only the background's history.");
  const past = el('div');
  box = el('div', { id: 'state' }, d.live ? now : then, past, life);
  fill(past, snapshots(app), conflicts(app), stuck(app));
  drawLife();
  if (d.live) {
    fill(now, muted('Reading…'));
    setTimeout(read, 0);
  }
  return { el: box, refresh: drawLife };
}
/** A request limiter's state in words. */
const limiter = (x) =>
  x ? `${num(x.running)} of ${num(x.limit)}${x.waiting ? `, ${num(x.waiting)} waiting` : ''}` : '';

/**
 * What was held at one moment: now, when an export was made, or when a
 * problem appeared. `b`: the background's part (src/dev/collect/background/held.js), `p`: the tabs'.
 */
function heldView(app, b, p, { t, problem = 'no Twitch tab answered', buttons = () => '' }) {
  const { d } = app;
  const h = b.held,
    until = (x) => (x > t ? `for ${span(x - t)} more at most` : '');
  const role = (id) =>
    [
      id === h.ownTab && "the extension's own",
      id === h.autoTab && h.autoBusyUntil > t && 'saving',
      id === h.compressTab && h.compressUntil > t && 'compressing',
    ].filter(Boolean);
  const copies = (p && p.tabs) || [];
  return [
    el(
      'section',
      { class: 'cards' },
      card(
        'Auto-save',
        h.autoBusyUntil > t ? 'Saving' : 'Idle',
        h.autoBusyUntil > t ? until(h.autoBusyUntil) : h.autoQueued ? 'another run is queued' : 'no run holds the lock',
      ),
      card(
        'Compressing',
        h.compressTab !== null && h.compressUntil > t ? `In tab ${h.compressTab}` : 'No',
        until(h.compressUntil),
      ),
      card(
        'Storage worker',
        p ? (p.workerAnswers ? 'Answers' : "Doesn't answer") : 'Not known',
        p ? '' : problem,
        p && !p.workerAnswers ? 'bad' : '',
      ),
      card(
        'twitch.tv storage',
        p && p.usage ? size(p.usage.usage) : '–',
        p && p.usage ? `of ${size(p.usage.quota)}` : '',
      ),
    ),
    buttons(h, t),
    el('h2', null, 'Alarms'),
    b.alarms.length
      ? table(
          [
            ['Alarm', (a) => ALARMS[a.name] || a.name],
            [
              'Rings in',
              (a) => (a.scheduledTime > t ? span(a.scheduledTime - t) : `${span(t - a.scheduledTime)} late`),
              'num',
            ],
            ['Every', (a) => (a.periodInMinutes ? `${a.periodInMinutes} min` : 'once'), 'num'],
            ['Last rang', (a) => when((((d.life || {}).alarms || {})[a.name] || {}).at)],
            ['Latest ever', (a) => span((((d.life || {}).alarms || {})[a.name] || {}).maxLateMs), 'num'],
          ],
          b.alarms,
        )
      : muted('None is set: auto-save is off.'),
    el('h2', null, 'Twitch tabs'),
    b.tabs.length
      ? table(
          [
            ['Tab', (x) => x.id],
            ['Page', (x) => x.path],
            ['Used for', (x) => role(x.id).join(', ')],
            [
              'State',
              (x) => (x.discarded ? 'put to sleep by the browser' : x.active ? 'in front' : 'in the background'),
            ],
          ],
          b.tabs,
        )
      : muted('None is open.'),
    p
      ? [
          p.steps && p.steps.length ? [el('h2', null, 'Compression, step by step'), stepTable(app, p.steps)] : '',
          el('h2', null, "Copies of the extension's code in those tabs"),
          copies.length
            ? table(
                [
                  ['Where', (x) => x.where],
                  ['Page', (x) => x.path || ''],
                  ['Checks', (x) => limiter(x.checks), 'num'],
                  ['Downloads to save', (x) => limiter(x.saves), 'num'],
                  [
                    'Memory held',
                    (x) => `${size(x.heldBytes)}${x.waitingForRoom ? `, ${num(x.waitingForRoom)} waiting` : ''}`,
                    'num',
                  ],
                  ['VODs open', (x) => num(x.jobs.length), 'num'],
                  [
                    'Asked of storage',
                    (x) => (x.storage ? `${num(x.storage.waiting)} waiting, ${num(x.storage.queued)} queued` : ''),
                    'num',
                  ],
                  ['Slowest answer', (x) => (x.storage ? span(x.storage.slowestMs) : ''), 'num'],
                  ['', (x) => (x.storage && x.storage.unavailable ? badge('No storage', 'bad') : '')],
                ],
                copies,
              )
            : muted('None answered.'),
          el('h2', null, 'Locks shared by the tabs'),
          p.locks && p.locks.held.length
            ? table(
                [
                  ['Lock', (x) => x],
                  ['Waiting for it', (x) => num(p.locks.pending.filter((y) => y === x).length), 'num'],
                ],
                [...new Set(p.locks.held)],
              )
            : muted('None is held.'),
        ]
      : muted(`The Twitch tabs' part can't be read: ${problem || 'asking…'}`),
    el('h2', null, 'What the background keeps'),
    table(
      [
        ['Name', (x) => x[0]],
        ['Size', (x) => size(x[1]), 'num'],
      ],
      b.bytes
        .slice()
        .sort((x, y) => y[1] - x[1])
        .slice(0, 12),
    ),
  ];
}

/** Kept from before. */
function snapshots(app) {
  const list = (app.d.snapshots || []).slice().reverse(),
    out = el('div', { class: 'detail', hidden: '' });
  if (!list.length)
    return [
      el('h2', null, 'When problems appeared'),
      muted('What was held is kept each time something serious goes wrong (the last 6). Nothing so far.'),
    ];
  const name = (s) => (app.vodByKey.get(s.vod) || {}).channel || s.vod;
  const show = (s) => {
    out.hidden = false;
    fill(
      out,
      el(
        'div',
        { class: 'detail-head' },
        el('b', null, `${when(s.at)}: ${s.why}`),
        el('span', { class: 'grow' }),
        link('Close', () => {
          out.hidden = true;
        }),
      ),
      heldView(app, s.background, s.page, { t: s.at }),
    );
  };
  return [
    el('h2', null, 'When problems appeared'),
    table(
      [
        ['When', (s) => when(s.at)],
        ['What went wrong', (s) => s.why],
        ['VOD', name],
        [
          'Running then',
          (s) =>
            [
              s.background.held.autoBusyUntil > s.at && 'auto-save',
              s.background.held.compressUntil > s.at && 'compressing',
              !s.page && 'no tab answered',
            ]
              .filter(Boolean)
              .join(', ') || 'nothing',
        ],
      ],
      list,
      { onrow: show },
    ),
    out,
  ];
}
/** What else replaced what the hook wrapped. */
function conflicts(app) {
  const by = new Map();
  for (const x of app.d.stats.flatMap((s) => s.conflicts || []).sort((a, b) => a.t - b.t)) {
    const k = `${x.what}|${x.when}|${x.where}|${x.code}`,
      y = by.get(k);
    if (y) {
      y.n++;
      y.last = x.t;
    } else by.set(k, Object.assign({ n: 1, last: x.t }, x));
  }
  return [
    el('h2', null, 'Other extensions on the page'),
    by.size
      ? [
          muted(
            'Another script put its own function in place of one that is changed here too. That is only a problem if it drops what it is given.',
          ),
          table(
            [
              ['Last seen', (x) => when(x.last)],
              ['Function', (x) => x.what],
              ['Changed', (x) => (x.when === 'before' ? 'before this extension' : 'after it')],
              ['In the', (x) => x.where],
              [
                'By',
                (x) => (twitchsOwn(x) ? 'Twitch itself' : secondCopy(x) ? 'another copy of VOD Unmuter' : 'not known'),
              ],
              ['Times', (x) => num(x.n), 'num'],
              ['Its code begins with', (x) => el('code', null, x.code || '')],
            ],
            [...by.values()].reverse(),
          ),
        ]
      : muted('None replaces the browser functions this extension changes.'),
  ];
}
/** What stood still: checks, downloads, storage calls, locks. */
function stuck(app) {
  const WHAT = { check: 'A check', save: 'A download to save', storage: 'A storage call', lock: 'A lock' };
  const list = app.d.stats
    .flatMap((s) => (s.stalls || []).map((x) => Object.assign({ vod: s.vod }, x)))
    .sort((a, b) => b.t - a.t);
  return list.length
    ? [
        el('h2', null, 'What stood still'),
        table(
          [
            ['When', (x) => when(x.t)],
            ['What', (x) => WHAT[x.what] || 'Compressing'],
            ['VOD', (x) => (app.vodByKey.get(x.vod) || {}).channel || x.vod || ''],
            ['Part', (x) => (x.num == null ? '' : x.num), 'num'],
            ['Step', (x) => x.step],
            ['For at least', (x) => span(x.ms), 'num'],
          ],
          list.slice(0, 100),
          {
            onrow: (x) =>
              app.go(
                'trace',
                Object.assign({ since: x.t - 10 * 6e4, until: x.t + 6e4 }, x.vod ? { vod: x.vod } : null),
              ),
          },
        ),
      ]
    : [el('h2', null, 'What stood still'), muted('Nothing.')];
}
