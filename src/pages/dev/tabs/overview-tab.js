// Dev page: the Overview, Channels, Storage, Tools and
// Compare tabs. (Log and Trace: dev-lines.js. VODs: dev-vods.js. Auto-save runs: dev-runs.js.)
import { api } from '../../page-parts/background-request.js';
import { channels, KEEPS } from '../../../dev/analysis/findings/channels.js';
import { decisionLines } from '../../../dev/analysis/findings/decisions.js';
import { findings, RULES, totals } from '../../../dev/analysis/findings/rules.js';
import {
  badge,
  bars,
  card,
  el,
  fold,
  link,
  muted,
  num,
  plural,
  qualityName,
  size,
  span,
  table,
  vodName,
  when,
} from '../kit/dev-ui.js';
import { runTool } from '../data/data.js';
import { keptRules, ownFindings } from './rules-tab.js';
import { spark } from '../kit/graphs.js';
import { spaceOverTime } from './space-tab.js';
import { problemList } from './problems-tab.js';
import { marksOf, sinceThen } from '../../../dev/analysis/compare.js';
import { perDay } from '../../../dev/analysis/lifespan.js';
import { ssaiBad as isSsaiBad } from '../../../dev/analysis/signals.js';
import { partFlow } from '../../../dev/analysis/inspect.js';
import { RATES, byDay, byVersion, daysOf } from '../../../dev/analysis/perf.js';
import { addDays } from '../../../dev/analysis/aggregate.js';
import { CAUSES, isKnown, lossCauses, missedVods, offTime } from '../../../dev/analysis/causes.js';

/** a / b as a percentage, or ''. */
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '');
/** One tab per open page shows the tool's progress, others its result. */
const progress = (t) => (t.total ? `${t.done} of ${t.total}…` : `${span(Date.now() - t.at)}…`);

/** Overview. */
export function overviewTab(app) {
  const { d } = app;
  const box = el('div');
  let rules = [],
    own = [];
  /** Your own rules read the whole log: once, then each minute while Live goes on. */
  const lookOwn = async () => {
    const had = own;
    try {
      own = rules.length ? await ownFindings(d, rules) : [];
    } catch (e) {
      own = [];
    }
    if (own !== had && (own.length || had.length)) draw();
  };
  const draw = () => {
    const list = findings(d)
        .concat(own)
        .sort((a, b) => b.level - a.level),
      t = totals(d);
    if (rules.length) lookOwn();
    const days = byDay(daysOf(d)).slice(-14),
      ends = perDay(app.archive, (d.live ? Date.now() : d.now) - 14 * 864e5);
    const trend = (c, values, about) => {
      const s = spark(values);
      if (s) {
        s.removeAttribute('aria-hidden');
        s.setAttribute('role', 'img');
        s.setAttribute('aria-label', about);
        c.append(s);
        c.dataset.tip = about;
      }
      return c;
    };
    const fresh = list.filter((f) => !isKnown(f, d.known, d.version)),
      serious = fresh.filter((f) => f.level === 3).length,
      look = fresh.filter((f) => f.level === 2).length;
    const lastRun = d.runs.filter((r) => r.result).pop();
    const ssaiAll = d.stats.flatMap((s) => s.ssai || []),
      ssaiOk = ssaiAll.filter((x) => x.outcome === 'switched').length,
      ssaiClean = ssaiAll.filter((x) => x.outcome === 'clean').length,
      ssaiBad = ssaiAll.filter(isSsaiBad).length;
    const ssaiGql = ssaiAll.filter((x) => x.kind === 'gql' && x.outcome === 'switched').length,
      ssaiMaster = ssaiAll.filter((x) => x.kind === 'master' && x.outcome === 'switched').length;
    const ssaiCard = ssaiAll.length
      ? card(
          'Twitch VOD SSAI',
          ssaiBad ? `${num(ssaiBad)} failed` : ssaiOk ? `${num(ssaiOk)} bypassed` : `${num(ssaiClean)} clean`,
          [
            ssaiGql && `${num(ssaiGql)} GQL`,
            ssaiMaster && `${num(ssaiMaster)} master`,
            ssaiClean && `${num(ssaiClean)} direct`,
            ssaiBad && `${num(ssaiOk)} bypassed`,
          ]
            .filter(Boolean)
            .join(' · ') || 'seen',
          ssaiBad ? 'bad' : ssaiOk ? 'good' : '',
        )
      : null;
    if (ssaiCard) {
      ssaiCard.style.cursor = 'pointer';
      ssaiCard.onclick = () => app.go('ssai');
    }
    const open = (f) =>
      f.filter
        ? app.go('trace', Object.assign({}, f.filter, f.filter.minMs ? { minMs: f.filter.minMs } : null))
        : f.tab === 'vod'
          ? app.openVod(f.vod)
          : app.go(f.tab, f.result);
    box.replaceChildren(
      el(
        'section',
        { class: 'cards', id: 'summary' },
        card(
          'Problems',
          serious + look ? `${serious} serious, ${look} to look at` : 'None',
          `${fresh.length - serious - look} note(s)${fresh.length < list.length ? `, ${list.length - fresh.length} known` : ''}`,
          serious ? 'bad' : look ? 'warn' : 'good',
        ),
        card(
          'Last auto-save run',
          lastRun ? (d.live ? `${span(Date.now() - lastRun.at)} ago` : when(lastRun.at)) : 'None',
          lastRun ? lastRun.result : 'none recorded',
        ),
        trend(
          card('Saved sound', size(t.saved.bytes), `${num(t.saved.parts)} parts of ${num(t.saved.vods)} VODs`),
          days.map((x) => x.saved),
          `Parts saved each day, last ${plural(days.length, 'day')}`,
        ),
        trend(
          card(
            'Gone before the first check',
            plural(t.sound.goneFirst, 'part'),
            `of ${num(t.sound.muted)} muted; ${num(t.sound.lost)} more lost between two checks`,
            t.sound.lost ? 'bad' : t.sound.goneFirst ? 'warn' : 'good',
          ),
          ends.map((x) => x.gone + x.lost),
          `Parts gone or lost, by the day the stream ended, last ${plural(ends.length, 'day')}`,
        ),
        trend(
          card('Downloaded', size(t.bytes), `${num(t.requests)} requests, ${num(t.vods)} VODs`),
          days.map((x) => x.bytes),
          `Downloaded each day, last ${plural(days.length, 'day')}`,
        ),
        trend(
          card(
            'Time per request',
            t.ms.median === null ? 'None' : span(t.ms.median),
            t.ms.slow === null ? '' : `slowest 5%: over ${span(t.ms.slow)}`,
          ),
          days.map(RATES.msPerRequest[1]),
          `Mean time per request each day, last ${plural(days.length, 'day')}`,
        ),
        ssaiCard,
      ),
      sinceLast(app, list),
      el('h2', null, 'Problems found'),
      problemList(app, list, open, draw),
      flow(app),
      lossList(app),
      el(
        'p',
        { class: 'muted' },
        `${num(RULES.length + rules.length)} rules${rules.length ? ` (${num(rules.length)} of yours)` : ''} looked at ${num(t.lines + d.bg.length)} lines. The log keeps 7 days. `,
        link('The log as a story', () => app.go('story')),
      ),
      el(
        'div',
        { class: 'cols' },
        el(
          'section',
          null,
          el('h2', null, 'Downloaded, by quality'),
          bars(
            Object.entries(t.bytesBy)
              .sort((a, b) => b[1] - a[1])
              .map(([q, b]) => ({ label: qualityName(q), value: b, text: `${size(b)}  ${pct(b, t.bytes)}` })),
          ),
        ),
        el(
          'section',
          null,
          el('h2', null, 'Parts saved from'),
          Object.keys(t.savedFrom).length
            ? bars(
                Object.entries(t.savedFrom)
                  .sort((a, b) => b[1] - a[1])
                  .map(([q, n]) => ({ label: qualityName(q), value: n, text: num(n) })),
              )
            : muted('No part saved in this log.'),
        ),
      ),
      el('h2', null, 'Requests, by kind'),
      table(
        [
          ['Kind', ([k]) => k],
          ['Requests', ([, x]) => num(Object.values(x).reduce((a, b) => a + b, 0)), 'num'],
          ['Found', ([, x]) => num(x[200] || 0), 'num'],
          ['Deleted', ([, x]) => num((x[403] || 0) + (x[404] || 0) + (x[410] || 0)), 'num'],
          [
            'Busy',
            ([, x]) => num(Object.entries(x).reduce((n, [s, c]) => n + (+s === 429 || +s >= 500 ? c : 0), 0)),
            'num',
          ],
          ['Failed or cancelled', ([, x]) => num(x.error || 0), 'num'],
          ['Median', ([k]) => span((t.msBy[k] || {}).median), 'num'],
          ['Slowest 5%', ([k]) => span((t.msBy[k] || {}).slow), 'num'],
        ],
        Object.entries(t.kinds),
      ),
      ...(t.play.total
        ? [
            el('h2', null, `How ${num(t.play.total)} muted parts were played`),
            bars(
              Object.entries(t.play.how)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 8)
                .map(([k, n]) => ({ label: k, value: n, text: num(n) })),
            ),
          ]
        : []),
    );
  };
  draw();
  keptRules()
    .then((r) => {
      rules = r;
      return lookOwn();
    })
    .catch(() => {});
  return { el: box, refresh: draw, live: true };
}
/** What changed since the export before: new, worse, no longer there. */
function sinceLast(app, list) {
  const { d } = app,
    was = d.lastExport;
  if (!was || !Array.isArray(was.problems)) return '';
  const first = d.stats.map((s) => s.first).filter(Boolean),
    x = sinceThen(
      was.problems,
      marksOf(list.filter((f) => !String(f.rule).startsWith('own-'))),
      first.length ? Math.min(...first) : 0,
    );
  const name = (vod) => {
    const v = app.vodByKey.get(vod);
    return v ? link(v.channel || 'VOD', () => app.openVod(vod)) : '';
  };
  const rows = [
    ...x.fresh.map((f) => ['New', 'bad', f, f.text]),
    ...x.worse.map((w) => ['Worse', 'warn', w.now, `${num(w.was.count)}, now ${num(w.now.count)}. ${w.now.text}`]),
    ...x.fixed.map((f) => ['Not seen any more', 'good', f, f.text]),
  ];
  return el(
    'details',
    { class: 'fold', id: 'sinceLast' },
    el(
      'summary',
      null,
      `Since the export of ${when(was.at)}${was.version && was.version !== d.version ? ` (${was.version})` : ''}: ${num(x.fresh.length)} new, ${num(x.worse.length)} worse, ${num(x.fixed.length)} not seen any more, ${num(x.same)} the same`,
    ),
    rows.length
      ? table(
          [
            ['', (r) => badge(r[0], r[1])],
            ['Problem', (r) => r[2].title],
            ['VOD', (r) => name(r[2].vod)],
            ['', (r) => r[3]],
          ],
          rows,
        )
      : muted('Nothing changed.'),
    x.forgotten.length ? muted(`${plural(x.forgotten.length, 'problem')} from before this log begins: not known.`) : '',
  );
}

/** Why sound was lost, and the VODs nothing ever looked at. */
const unfolded = new Set();
/** Where every muted part went: each bar is a part of the one above it. */
function flow(app) {
  const f = partFlow(app.vods),
    small = app.d.stats.reduce((n, s) => n + s.compress.reduce((a, c) => a + (c.changed || 0), 0), 0);
  if (!f.muted) return '';
  const row = (label, value, about) => ({
    label,
    value,
    text: `${num(value)}${value && f.muted ? `, ${Math.round((100 * value) / f.muted)}%` : ''}${about ? `: ${about}` : ''}`,
  });
  return el(
    'div',
    { id: 'flow' },
    el('h2', null, 'Where the muted parts went'),
    bars([
      row('Muted by Twitch', f.muted),
      row(
        'Still there when checked',
        f.restorable,
        [f.gone && `${num(f.gone)} already deleted`, f.unchecked && `${num(f.unchecked)} not checked`]
          .filter(Boolean)
          .join(', '),
      ),
      row('Saved here now', f.saved, f.left ? `${num(f.left)} not saved, or deleted here since` : ''),
    ]),
    small ? muted(`${num(small)} parts were compressed in this log.`) : '',
  );
}
/** The VODs that lost parts. */
function lossList(app) {
  const { d } = app,
    now = d.live ? Date.now() : d.now,
    off = offTime(d),
    causes = lossCauses(app.archive, off);
  const missed = missedVods(d, app.vods, now, (id) => {
    const l = decisionLines(d, id);
    return l.length ? l[l.length - 1].text : '';
  });
  const name = (r) => (r.key ? link(r.channel || r.vodId, () => app.openVod(r.key)) : r.channel || r.vodId);
  return el(
    'div',
    { id: 'losses' },
    causes.length
      ? [
          el('h2', null, 'Why sound was lost'),
          bars(
            causes.map((c) => ({
              label: CAUSES[c.cause],
              value: c.parts,
              text: `${num(c.parts)} parts, ${plural(c.n, 'VOD')}`,
            })),
          ),
          fold(
            unfolded,
            'why',
            'VOD by VOD',
            table(
              [
                ['Ended', (x) => when(x.r.endedAt)],
                ['VOD', (x) => name(x.r)],
                ['Why', (x) => x.why],
              ],
              causes
                .flatMap((c) => c.list)
                .sort((a, b) => (b.r.endedAt || 0) - (a.r.endedAt || 0))
                .slice(0, 200),
            ),
          ),
        ]
      : '',
    missed.length
      ? fold(
          unfolded,
          'missed',
          `${plural(missed.length, 'VOD')} of the last week never checked`,
          table(
            [
              ['Ended', (x) => when(x.v.endedAt)],
              ['Channel', (x) => x.v.channel || '?'],
              ['Title', (x) => x.v.title || x.v.vodId, 'title'],
              ['Why', (x) => x.why],
            ],
            missed,
          ),
        )
      : '',
  );
}

/** Channels. */
export function channelsTab(app) {
  const list = channels(app.d);
  const sorts = {
    risk: ['Most at risk', (a, b) => b.risk - a.risk || b.last - a.last],
    bytes: ['Most downloaded', (a, b) => b.bytes - a.bytes],
    lost: ['Most lost', (a, b) => b.lost + b.goneFirst - a.lost - a.goneFirst],
    name: ['Name', (a, b) => a.name.localeCompare(b.name)],
  };
  const box = el('div'),
    pick = el(
      'select',
      { 'aria-label': 'Sort by' },
      Object.entries(sorts).map(([k, [t]]) => el('option', { value: k }, t)),
    );
  const looks = (c) => {
    const marks = c.checks.length
      ? c.checks.slice(-12).map((x) => [x.hours, x.left, x.of])
      : c.looks.slice(-12).map((x) => [x.hours, x.there ? 1 : 0, 1]);
    return marks.length
      ? el(
          'span',
          { class: 'looks' },
          marks.map(([h, left, of]) =>
            el(
              'span',
              {
                class: left === 0 ? 'none' : left < of ? 'some' : 'all',
                title: `${h} h after the stream: ${of > 1 ? `${left} of ${of} parts` : left ? 'still there' : 'nothing'} left`,
              },
              `${Math.round(h)}h ${of > 1 ? pct(left, of) : left ? 'yes' : 'no'}`,
            ),
          ),
        )
      : '';
  };
  const draw = () =>
    box.replaceChildren(
      el(
        'div',
        { class: 'filters' },
        'Sort by',
        pick,
        el(
          'span',
          { class: 'muted' },
          'Each mark: hours after the stream, and how much of the muted sound Twitch still had.',
        ),
      ),
      list.length
        ? table(
            [
              ['Channel', (c) => c.name],
              ['Its sound', (c) => badge(KEEPS[c.keeps], { none: 'bad', short: 'warn', long: 'good' }[c.keeps])],
              ['What checks found', looks],
              ['VODs', (c) => num(c.vods), 'num'],
              ['Muted parts', (c) => num(c.muted), 'num'],
              ['Saved', (c) => num(c.saved), 'num'],
              ['Gone before the first check', (c) => num(c.goneFirst), 'num'],
              ['Lost', (c) => num(c.lost), 'num'],
              ['VODs all deleted', (c) => num(c.gone), 'num'],
              ['Downloaded', (c) => size(c.bytes), 'num'],
            ],
            list.slice().sort(sorts[pick.value][1]),
            { onrow: (c) => app.go('channel', c.login) },
          )
        : muted('No channel yet.'),
    );
  pick.addEventListener('change', draw);
  draw();
  return { el: box, refresh: () => app.show('channels') };
}

/**
 * Storage.
 * What these dev tools cost: their lines, and the time to write them.
 */
function ownCost(app) {
  const { d } = app,
    t = totals(d),
    c = d.stats.reduce(
      (a, s) => {
        const x = s.devCost || { lines: 0, ms: 0, writes: 0 };
        return { lines: a.lines + x.lines, ms: a.ms + x.ms, writes: a.writes + x.writes };
      },
      { lines: 0, ms: 0, writes: 0 },
    );
  const first = Math.min(...d.stats.map((s) => s.first).filter(Boolean)),
    hours = Math.max(1, ((d.live ? Date.now() : d.now) - first) / 36e5),
    top = Object.entries(t.stages)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
  if (!t.lines) return '';
  return el(
    'div',
    { id: 'ownCost' },
    el('h2', null, 'What the dev log itself costs'),
    el(
      'p',
      null,
      `${num(t.lines)} lines, ${num(Math.round(t.lines / hours))} an hour. ${c.lines ? `Writing them took ${(c.ms / c.lines).toFixed(2)} ms a line, ${num(Math.round(c.lines / Math.max(1, c.writes)))} at a time: ${span(c.ms)} for ${num(c.lines)} lines.` : 'The time to write them is measured from this version on.'}`,
    ),
    bars(top.map(([k, n]) => ({ label: k, value: n, text: num(n) }))),
  );
}
/** The Storage tab. */
export function storageTab(app) {
  const { d } = app;
  const box = el('div'),
    out = el('div', { id: 'storage' }),
    state = el('span', { class: 'muted' });
  const last = d.tools.filter((t) => t.tool === 'storage check' && t.result).pop();
  const draw = (t) => {
    const r = t.result;
    const used = [
      ['Saved sound', r.audio.bytes],
      ['Dev log', r.devLog.bytes],
      ['Remembered deletions', r.gone.bytes],
      ['VOD records', r.records.bytes],
    ];
    out.replaceChildren(
      el(
        'section',
        { class: 'cards' },
        card('Saved sound', size(r.audio.bytes), `${num(r.audio.parts)} parts, ${num(r.audio.vods)} VODs`),
        card(
          'twitch.tv uses',
          r.usage === undefined ? 'Not told' : size(r.usage),
          r.quota ? `of ${size(r.quota)} the browser allows` : '',
        ),
        card('Dev log', size(r.devLog.bytes), `${num(r.devLog.lines)} of 200,000 lines, about`),
        card(
          'Health',
          r.problems.length ? `${r.problems.length} problem(s)` : 'No problem',
          r.read !== undefined ? `${num(r.read)} parts read` : 'sound not read',
          r.problems.length ? 'bad' : 'good',
        ),
      ),
      r.problems.length
        ? el(
            'ul',
            { class: 'findings' },
            r.problems.map((p) =>
              el(
                'li',
                null,
                badge('Problem', 'bad'),
                el(
                  'div',
                  null,
                  p.kind
                    ? [el('b', null, `${num(p.count)} ${p.kind}`), el('pre', null, p.examples.join('\n'))]
                    : String(p),
                ),
              ),
            ),
          )
        : '',
      el('h2', null, 'What takes room'),
      bars(used.map(([label, value]) => ({ label, value, text: size(value) }))),
      el('h2', null, 'Saved sound, by format'),
      bars(
        Object.entries(r.audio.formats)
          .sort((a, b) => b[1].bytes - a[1].bytes)
          .map(([k, f]) => ({ label: k, value: f.bytes, text: `${size(f.bytes)}, ${num(f.parts)} parts` })),
      ),
      el(
        'p',
        { class: 'muted' },
        `${num(r.waiting.length)} VOD(s) waiting to be compressed · ${num(r.gone.files)} deleted files remembered for ${num(r.gone.vods)} VODs · ${r.persisted ? 'the browser promised to keep this storage' : 'the browser may clear this storage when the disk is full'} · checked ${when(t.at)}`,
      ),
    );
  };
  const check = async (deep, button) => {
    button.disabled = true;
    try {
      const t = await runTool({ act: 'health', deep }, (x) => {
        state.textContent = `Reading ${progress(x)}`;
      });
      d.tools.push(t);
      state.textContent = '';
      draw(t);
    } catch (e) {
      state.textContent = `The check failed: ${e.message}`;
    }
    button.disabled = false;
  };
  const quick = el('button', { type: 'button', onclick: (e) => check(false, e.target) }, 'Check now');
  box.append(
    spaceOverTime(app),
    ownCost(app),
    el('h2', null, 'What is in it'),
    d.live
      ? el(
          'div',
          { class: 'filters' },
          quick,
          el('button', { type: 'button', onclick: (e) => check(true, e.target) }, 'Read every saved part'),
          state,
          el('span', { class: 'muted' }, 'Only looks, never changes anything.'),
        )
      : '',
    out,
  );
  if (last) draw(last);
  else if (d.live) check(false, quick);
  else out.append(muted('No storage check in this export.'));
  return { el: box };
}

// Tools.
export const FAULTS = {
  busy: ['Twitch is busy', "Half of the extension's downloads answer 503. No request is sent for those."],
  slow: ['Twitch is slow', 'Every download waits 3 s first.'],
  silent: ['Connections hang', 'One in eight never answers (dropped after 30 s).'],
  full: ['Storage is full', 'Saving a part answers "no room left".'],
  hang: [
    'Compression stops answering',
    'The next VOD to compress waits until this is off. The Compression tab says so after a minute.',
  ],
};
const FAULT_MINUTES = 10;
/** The Tools tab. */
export function toolsTab(app) {
  const { d } = app;
  const box = el('div'),
    bench = el('div', { id: 'bench' }),
    state = el('span', { class: 'muted' });
  const rows = () => d.tools.filter((t) => t.tool === 'benchmark' && t.result).reverse();
  const browser = (ua) =>
    (/Firefox\/(\d+)/.exec(ua || '') || /Chrome\/(\d+)/.exec(ua || '') || ['?'])[0].replace('/', ' ');
  const drawBench = () =>
    bench.replaceChildren(
      rows().length
        ? table(
            [
              ['When', (t) => when(t.at)],
              ['Browser', (t) => browser(t.userAgent)],
              ['Version', (t) => t.ver],
              ['Encoder', (t) => t.result.encoder],
              ['Cores', (t) => t.result.cores || '?', 'num'],
              ['One at a time', (t) => (t.result.runs[0] ? `${t.result.runs[0].msPerPart} ms/part` : ''), 'num'],
              ['Two at once', (t) => (t.result.runs[1] ? `${t.result.runs[1].msPerPart} ms/part` : ''), 'num'],
              [
                'Two is',
                (t) =>
                  t.result.speedup
                    ? el('b', null, `${t.result.speedup}× ${t.result.speedup >= 1 ? 'as fast' : '(slower)'}`)
                    : t.result.error || '',
                'num',
              ],
              ['Write', (t) => `${t.result.writeMsPerPart ?? '?'} ms`, 'num'],
              ['Read', (t) => `${t.result.readMsPerPart ?? '?'} ms`, 'num'],
            ],
            rows(),
          )
        : muted('Not measured yet.'),
    );
  const runBench = async (e) => {
    const b = e.target;
    b.disabled = true;
    try {
      d.tools.push(
        await runTool({ act: 'benchmark' }, (t) => {
          state.textContent = `Compressing ${progress(t)}`;
        }),
      );
      state.textContent = '';
      drawBench();
    } catch (x) {
      state.textContent = `The benchmark failed: ${x.message}`;
    }
    b.disabled = false;
  };
  const on = d.faults && d.faults.until > Date.now() ? d.faults : {};
  const flip = async (k, value) => {
    const { devFaults } = await api.storage.local.get({ devFaults: null });
    const next = Object.assign({}, devFaults && devFaults.until > Date.now() ? devFaults : {}, { [k]: value });
    const any = Object.keys(FAULTS).some((x) => next[x]);
    d.faults = any ? Object.assign(next, { until: Date.now() + FAULT_MINUTES * 6e4 }) : null;
    await api.storage.local.set({ devFaults: d.faults });
    app.banner();
  };
  const alerts = el('input', { type: 'checkbox', id: 'alertsOn' });
  alerts.checked = !d.alertsOff;
  alerts.addEventListener('change', () => {
    d.alertsOff = !alerts.checked;
    api.storage.local.set({ devAlertsOff: d.alertsOff });
  });
  box.append(
    el('h2', null, 'Benchmark'),
    el(
      'p',
      { class: 'muted' },
      'Compresses the same 60 made-up parts one at a time, then two at once, and times the storage. None of your saved sound is read or changed.',
    ),
    d.live
      ? el(
          'div',
          { class: 'filters' },
          el('button', { type: 'button', id: 'runBench', onclick: runBench }, 'Run the benchmark'),
          state,
        )
      : '',
    bench,
  );
  if (d.live) {
    box.append(
      el('h2', null, 'Failure switches'),
      el(
        'p',
        { class: 'muted' },
        `Make failures happen to see how the extension copes. Only its own work is touched, never the player's. They turn off after ${FAULT_MINUTES} min.`,
      ),
      el(
        'div',
        { class: 'switches', id: 'faults' },
        Object.entries(FAULTS).map(([k, [title, about]]) => {
          const c = el('input', { type: 'checkbox', value: k });
          c.checked = !!on[k];
          c.addEventListener('change', () => flip(k, c.checked));
          return el('label', null, c, el('span', null, el('b', null, title), el('span', { class: 'muted' }, about)));
        }),
      ),
      el('h2', null, 'Alerts'),
      el(
        'div',
        { class: 'switches' },
        el(
          'label',
          null,
          alerts,
          el(
            'span',
            null,
            el('b', null, 'Mark the toolbar icon'),
            el(
              'span',
              { class: 'muted' },
              'When the extension crashes, the player stops with an error, a request hangs, compression stands still or sound is lost. Opening this page clears it.',
            ),
          ),
        ),
      ),
    );
  }
  const others = d.tools
    .filter((t) => t.tool !== 'benchmark')
    .reverse()
    .slice(0, 50);
  box.append(
    el('h2', null, 'Asked from this page'),
    others.length
      ? table(
          [
            ['When', (t) => when(t.at)],
            ['What', (t) => t.tool],
            [
              'VOD',
              (t) => {
                const v = app.vodByKey.get(t.vod);
                return v ? link(vodName(v).slice(0, 70), () => app.openVod(t.vod)) : t.vod || '';
              },
            ],
            ['Result', (t) => (t.error ? badge('Failed', 'bad') : t.state === 'running' ? 'running' : 'done')],
            ['Took', (t) => span(t.ms), 'num'],
            ['', (t) => t.error || ''],
          ],
          others,
        )
      : muted('Nothing yet.'),
  );
  drawBench();
  return { el: box };
}

/**
 * Compare.
 * More than two: rates only, oldest first, with the change since the one before.
 */
function compareMany(app) {
  const list = app
    .sources()
    .map((d) => ({
      d,
      t: totals(d),
      days: Object.values(byVersion(daysOf(d))).reduce((a, x) => addDays(a, { all: x }), {}).all || {},
    }))
    .sort((a, b) => (a.d.live ? Infinity : a.d.now) - (b.d.live ? Infinity : b.d.now));
  const parts = (x) => Object.values(x.t.savedFrom).reduce((a, b) => a + b, 0),
    share = (n, of) => (of ? n / of : null),
    pct = (n) => `${(100 * n).toFixed(n < 0.1 ? 1 : 0)}%`;
  const rows = [
    ['Exported', (x) => (x.d.live ? 'now' : when(x.d.now))],
    ['Version', (x) => x.d.version],
    ['VODs', (x) => x.t.vods, num],
    ['Parts saved', parts, num],
    ['Muted parts gone before the first check', (x) => share(x.t.sound.goneFirst, x.t.sound.muted), pct],
    ['Lost between two checks', (x) => share(x.t.sound.lost, x.t.sound.muted), pct],
    ...Object.entries(RATES).map(([k, [label, f]]) => [
      label,
      (x) => f(x.days),
      { bytesPerPart: size, storedPerPart: size, requestsPerPart: (n) => n.toFixed(1), failedShare: pct }[k] || span,
    ]),
    ...RULES.map((r) => [
      `Problem: ${r.title}`,
      (x) =>
        findings(x.d)
          .filter((f) => f.rule === r.id)
          .reduce((n, f) => n + (f.count || 1), 0),
      num,
    ]).filter((r) => list.some((x) => r[1](x))),
  ];
  const cell = (r, i) => {
    const v = r[1](list[i]);
    if (!r[2]) return v;
    if (v === null) return '–';
    const was = i ? r[1](list[i - 1]) : null,
      by = was ? v / was : 1;
    return [
      r[2](v),
      was && Math.abs(by - 1) > 0.1
        ? el('span', { class: 'muted' }, ` ${by > 1 ? '+' : '−'}${Math.abs(Math.round(100 * (by - 1)))}%`)
        : '',
    ];
  };
  return el(
    'div',
    { id: 'compare' },
    muted('Oldest first; the change is since the one before it. They cover different times and VODs, so mostly rates.'),
    table([['', (r) => r[0]], ...list.map((x, i) => [x.d.name, (r) => el('span', null, cell(r, i)), 'num'])], rows),
  );
}
/** The Compare tab: this export against an earlier one. */
export function compareTab(app) {
  const [a, b] = app.compared();
  const A = totals(a),
    B = totals(b);
  const fa = findings(a),
    fb = findings(b);
  const hours = (d) => {
    const s = d.stats.filter((x) => x.first);
    return s.length ? (Math.max(...s.map((x) => x.last)) - Math.min(...s.map((x) => x.first))) / 36e5 : 0;
  };
  const count = (list, id) => list.filter((f) => f.rule === id).reduce((n, f) => n + (f.count || 1), 0);
  const per = (n, d) => (d ? n / d : 0);
  const parts = (t) => Object.values(t.savedFrom).reduce((x, y) => x + y, 0);
  const rows = [
    ['Version', Object.keys(A.versions).join(', ') || a.version, Object.keys(B.versions).join(', ') || b.version],
    ['Time covered', span(hours(a) * 36e5), span(hours(b) * 36e5)],
    ['VODs', A.vods, B.vods, num],
    ['Requests', A.requests, B.requests, num],
    ['Downloaded', A.bytes, B.bytes, size],
    ['Muted parts', A.sound.muted, B.sound.muted, num],
    ['Gone before the first check', A.sound.goneFirst, B.sound.goneFirst, num],
    ['Lost between two checks', A.sound.lost, B.sound.lost, num],
    ['Parts saved', parts(A), parts(B), num],
    ['Downloaded per part saved', per(A.bytes, parts(A)), per(B.bytes, parts(B)), size],
    ['Requests per VOD', per(A.requests, A.vods), per(B.requests, B.vods), (n) => n.toFixed(0)],
    ...['check', 'save', 'play'].flatMap((k) => [
      [`${k}: median time`, (A.msBy[k] || {}).median || 0, (B.msBy[k] || {}).median || 0, span],
      [`${k}: slowest 5%`, (A.msBy[k] || {}).slow || 0, (B.msBy[k] || {}).slow || 0, span],
    ]),
    ['Straight from check to saving', A.handed, B.handed, num],
    ['Downloads repeated', A.downloadsAgain, B.downloadsAgain, num],
    [
      'Longest wait for room',
      Math.max(0, ...a.stats.map((s) => s.gate.max)),
      Math.max(0, ...b.stats.map((s) => s.gate.max)),
      span,
    ],
    ...RULES.map((r) => [`Problem: ${r.title}`, count(fa, r.id), count(fb, r.id), num]).filter((r) => r[1] || r[2]),
  ];
  if (app.sources().length > 2) return { el: compareMany(app) };
  return {
    el: el(
      'div',
      { id: 'compare' },
      el(
        'p',
        { class: 'muted' },
        'The two logs cover different times and VODs: compare the rates (per part, per VOD, time per request) before the totals.',
      ),
      table(
        [
          ['', (r) => r[0]],
          [a.name, (r) => (r[3] ? r[3](r[1]) : r[1]), 'num'],
          [b.name, (r) => (r[3] ? r[3](r[2]) : r[2]), 'num'],
          [
            'Change',
            (r) =>
              r[3] && r[1] ? `${r[2] >= r[1] ? '+' : '−'}${Math.abs(Math.round((100 * (r[2] - r[1])) / r[1]))}%` : '',
            'num',
          ],
        ],
        rows,
      ),
    ),
  };
}
