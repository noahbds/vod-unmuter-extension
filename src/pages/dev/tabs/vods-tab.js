// Dev page: every VOD traced, and one VOD's whole story: timeline, part map,
// downloads, checks, its saved sound, its traces, and what can be done to it.
import { decisionLines, isSelection } from '../../../dev/analysis/findings/decisions.js';
import { findings, soundProblems } from '../../../dev/analysis/findings/rules.js';
import {
  LEFT_ALONE,
  leftAlone,
  PART_STATES,
  partMap,
  RESULTS,
  timeline,
  vodList,
} from '../../../dev/analysis/findings/vods.js';
import { NUDGE_SEC, GIVEN, countsOf, sittings, stretches } from '../../../dev/analysis/playback.js';
import { requestsOf } from '../../../dev/analysis/aggregate.js';
import { lengthsOf } from '../../../dev/analysis/awake.js';
import { testFileOf } from '../../../dev/analysis/vod-test.js';
import {
  badge,
  bars,
  card,
  clock,
  download,
  el,
  fold,
  legend,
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
import { lanes } from '../kit/charts.js';
import { askBackground, bgLines, devAsk, runTool } from '../data/data.js';
import { traceList } from './log-and-trace-tab.js';
import { deadlineWords } from './channel-tab.js';
import { downloads, drift, errorsAround, loudness, spectrogram, storyOf, strip, vodTools } from './inspect-tab.js';
import { bufferChart, jobInspector, leftOverTime, playlists } from './vod-more-tab.js';

const KIND = {
  saved: 'good',
  partly: 'warn',
  removed: '',
  notsaved: 'warn',
  failed: 'bad',
  gone: 'gone',
  unmuted: '',
  live: '',
  unchecked: 'warn',
  unknown: '',
};

// What auto-save leaves alone.
const opened = new Set();
/** How much of a VOD was played. */
const share = (x) =>
  x.length
    ? `${Math.floor(Math.min(100, (100 * x.played) / x.length))}% of ${clock(x.length)}`
    : x.played
      ? `${clock(x.played)} of a length not known yet`
      : '';
/** A button that lets auto-save take a VOD again. */
const allowAgain = (app, x, then) =>
  el(
    'button',
    {
      type: 'button',
      class: 'allow',
      title: 'Forgets that you deleted it, and what you watched of it',
      onclick: async (e) => {
        e.stopPropagation();
        const b = e.currentTarget;
        b.disabled = true;
        const r = await askBackground({ vu: 'devWanted', vodId: x.vodId });
        if (r && r.ok) return app.reload(then);
        b.disabled = false;
        b.textContent = 'It failed: try again';
        b.title = (r && r.error) || '';
        return undefined;
      },
    },
    'Allow again',
  );
/** The VODs auto-save left alone. */
function leftAloneList(app) {
  const rows = leftAlone(app.d, app.vods),
    left = rows.filter((x) => x.reason).length;
  if (!rows.length) return null;
  return fold(
    opened,
    'alone',
    `Auto-save leaves ${plural(left, 'VOD')} alone${rows.length > left ? `, and you're partway through ${num(rows.length - left)}` : ''}`,
    el(
      'p',
      { class: 'muted' },
      "A VOD whose saved sound you deleted, or that you watched to 90%, isn't saved again. What you watch is only noted while auto-save is on, and forgotten after 14 days. Once allowed, a VOD is looked at in the next run, if it ended less than 7 days ago.",
    ),
    el(
      'div',
      { id: 'leftAlone' },
      table(
        [
          ['Left alone', (x) => badge(LEFT_ALONE[x.reason], x.reason ? 'warn' : '')],
          ['Channel', (x) => x.channel || '?'],
          ['Title', (x) => x.title || `VOD ${x.vodId}`, 'title'],
          ['Watched', share, 'num'],
          ['When', (x) => when(x.at)],
          ['', (x) => (x.reason && app.d.live ? allowAgain(app, x, () => app.go('vods')) : '')],
        ],
        rows,
        { onrow: (x) => app.openVod(x.key), can: (x) => !!x.key },
      ),
    ),
  );
}

// The list.
let state = { words: '', result: '' };
/** The VODs tab. */
export function vodsTab(app, result, words) {
  if (result !== undefined && result !== null) state = { words: '', result };
  if (words) state = { words, result: '' };
  const q = el('input', {
    id: 'vq',
    type: 'search',
    placeholder: 'Channel, title or VOD id…',
    autocomplete: 'off',
    spellcheck: 'false',
    value: state.words,
  });
  const count = el('span', { class: 'muted', id: 'vodCount' }),
    out = el('div', { id: 'vods' }),
    chips = el('span', { class: 'chips' });
  const byId = new Map(app.archive.map((r) => [r.vodId, r]));
  const draw = () => {
    state.words = q.value;
    const w = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const all = app.vods.filter((v) => {
      const t = `${v.channel} ${v.title} ${v.vodId} ${v.key}`.toLowerCase();
      return w.every((x) => t.includes(x));
    });
    const n = {};
    for (const v of all) n[v.result] = (n[v.result] || 0) + 1;
    chips.replaceChildren(
      ...[
        ['', 'All', all.length],
        ...Object.entries(RESULTS)
          .filter(([k]) => n[k])
          .map(([k, t]) => [k, t, n[k]]),
      ].map(([k, t, c]) =>
        el(
          'button',
          {
            type: 'button',
            class: 'chip' + (state.result === k ? ' on' : ''),
            'aria-pressed': String(state.result === k),
            onclick: () => {
              state.result = k;
              draw();
            },
          },
          `${t} ${c}`,
        ),
      ),
    );
    const list = all.filter((v) => !state.result || v.result === state.result);
    count.textContent = `${num(list.length)} VOD(s)`;
    out.replaceChildren(
      list.length
        ? table(
            [
              ['Result', (v) => badge(RESULTS[v.result], KIND[v.result])],
              ['Channel', (v) => v.channel || '?'],
              ['Streamed', (v) => (v.streamedAt ? new Date(v.streamedAt).toLocaleDateString() : '')],
              [
                'Title',
                (v) =>
                  v.title ||
                  (v.key
                    ? v.vodId || v.key
                    : `${v.vodId}, ${v.rec ? 'known to auto-save' : 'only watched for muting'}`),
                'title',
              ],
              [
                'Muted',
                (v) => (v.muted ? num(v.muted) : v.watch && v.watch.mutedSec ? `${v.watch.mutedSec} s` : ''),
                'num',
              ],
              ['Restorable', (v) => (v.restorable == null ? '' : num(v.restorable)), 'num'],
              ['Saved', (v) => (v.key || v.savedParts ? num(v.savedParts) : ''), 'num'],
              ['Gone before the first check', (v) => (v.goneFirst ? num(v.goneFirst) : ''), 'num'],
              ['Lost', (v) => (v.lost ? el('b', { class: 'bad' }, num(v.lost)) : ''), 'num'],
              ['Requests', (v) => (v.stat ? num(requestsOf(v.stat)) : ''), 'num'],
              ['Downloaded', (v) => (v.stat && v.stat.bytes ? size(v.stat.bytes) : ''), 'num'],
              [
                'What is left',
                (v) => {
                  const r = v.restorable > v.savedParts && byId.get(v.vodId),
                    w = r && deadlineWords(app, r, app.d.live ? Date.now() : app.d.now);
                  return w ? el('span', { class: w.level === 'bad' ? 'bad' : null, 'data-tip': w.why }, w.text) : '';
                },
              ],
              ['Last seen', (v) => when(v.last)],
            ],
            list,
            { onrow: (v) => app.openVod(v.key), can: (v) => !!v.key },
          )
        : muted('No VOD matches.'),
    );
  };
  q.addEventListener('input', draw);
  draw();
  return {
    el: el(
      'div',
      null,
      el('div', { class: 'filters' }, q, chips, el('span', { class: 'grow' }), count),
      leftAloneList(app),
      out,
    ),
    refresh: draw,
  };
}

// One VOD.
const STATE_MARK = { saved: '', compressed: '', removed: '–', restorable: '!', failed: '×', gone: '', skipped: '' };
/**
 * A VOD's page. Its stored parts are read when it has some (otherwise the
 * traces alone). The buffer's lines know the VOD by its Twitch id: it may
 * have nothing muted.
 */
export function vodPage(app, key) {
  const { d } = app;
  const v = app.vodByKey.get(key) || vodList(d).find((x) => x.key === key);
  if (!v) return { el: muted("This VOD isn't in this log any more.") };
  const s = v.stat;
  const box = el('div', { id: 'vod' }),
    map = el('div', { id: 'partmap' }, muted('Reading its traces…')),
    part = el('div', { class: 'detail', id: 'part', hidden: '' }),
    time = el('div', { id: 'timeline' }),
    played = el('div', { id: 'playback' }, muted('Reading its traces…')),
    says = el('span', { class: 'muted', role: 'status', id: 'vodState' });
  const list = traceList(app, "This VOD's traces");
  let traces = [],
    parts = [];
  const about = { vod: key, vodId: v.vodId, title: v.title, channel: v.channel, streamedAt: v.streamedAt };
  const act = (text, dev, what, after) =>
    el(
      'button',
      {
        type: 'button',
        disabled: !v.vodId && dev.act !== 'compress' && dev.act !== 'sound' ? '' : null,
        title: what,
        onclick: async (e) => {
          const b = e.target;
          b.disabled = true;
          says.textContent = `${text}: asking…`;
          try {
            const t = await runTool(Object.assign({}, about, dev), (x) => {
              says.textContent = `${text}: ${x.total ? `${x.done} of ${x.total}` : span(Date.now() - x.at)}…`;
            });
            d.tools.push(t);
            says.textContent = `${text}: ${after ? after(t.result) : 'done'}`;
            if (dev.act === 'sound') drawSound(t);
            else await app.reload(() => app.openVod(key, says.textContent));
          } catch (x) {
            says.textContent = `${text} failed: ${x.message}`;
          }
          b.disabled = false;
        },
      },
      text,
    );
  const saved = (r) =>
    r && r.ok ? `${r.restorable} of ${r.muted} restorable, ${r.saved} saved` : (r && r.error) || 'done';

  const sound = el('div', { id: 'sound' });
  const drawSound = (t) => {
    const r = t.result,
      bad = soundProblems(r);
    sound.replaceChildren(
      el('h2', null, 'Saved sound'),
      el(
        'p',
        null,
        badge(bad.length ? 'Problem' : 'Good', bad.length ? 'bad' : 'good'),
        ` ${num(r.parts)} parts read ${when(t.at)} in ${span(t.ms)}: ${bad.join(', ') || 'every part decodes, and they follow each other'}.`,
      ),
      table(
        [
          ['Found', (x) => x[0]],
          ['Parts', (x) => x[1]],
        ],
        [
          [
            'Formats',
            Object.entries(r.formats)
              .map(([k, n]) => `${k}: ${n}`)
              .join(', '),
          ],
          ["Can't be decoded", r.unreadable.join(', ') || 'none'],
          ['Silent from end to end', r.silent.join(', ') || 'none'],
          ['Missing or repeated time before', r.gaps.map((g) => `${g.num} (${g.ms} ms)`).join(', ') || 'none'],
          [`Short silence where it meets the part before (${r.joins} joins)`, r.holes.join(', ') || 'none'],
          [
            'The same silence in the middle of parts, to compare',
            `${r.elsewhere.holes} of ${r.elsewhere.tested} places`,
          ],
          ...Object.entries(r.joinKinds || {}).map(([k, x]) => [
            `Joins ${k}`,
            `${x.holes} short silence(s) in ${x.joins}`,
          ]),
        ],
      ),
    );
  };

  const drawPart = (p) => {
    const out = el('div', { class: 'player' }),
      msg = el('span', { class: 'muted', role: 'status' });
    const ask = async (b, dev, then) => {
      b.disabled = true;
      msg.textContent = 'Asking…';
      try {
        then(await devAsk(Object.assign({ vod: key, num: p.num }, dev)));
        msg.textContent = '';
      } catch (e) {
        msg.textContent = e.message;
      }
      b.disabled = false;
    };
    const has = p.state === 'saved' || p.state === 'compressed';
    part.hidden = false;
    part.replaceChildren(
      el(
        'div',
        { class: 'detail-head' },
        el('b', null, `Part ${p.num}${p.start !== undefined ? `, at ${clock(p.start)}` : ''}`),
        badge(
          PART_STATES[p.state],
          { saved: 'good', compressed: 'good', failed: 'bad', restorable: 'warn', gone: 'gone' }[p.state],
        ),
      ),
      el(
        'p',
        { class: 'muted' },
        [
          p.verdict,
          p.checkMs != null && `checked in ${span(p.checkMs)}`,
          p.from && `saved from ${qualityName(p.from)}`,
          p.downloaded && `${size(p.downloaded)} downloaded`,
          p.bytes && `${size(p.bytes)} stored`,
          p.kbps && `${p.kbps} kbps`,
          p.audioOnly && `audio-only file: ${p.audioOnly}`,
          p.error,
        ]
          .filter(Boolean)
          .join(' · '),
      ),
      el(
        'div',
        { class: 'row-actions' },
        d.live && has
          ? el(
              'button',
              { type: 'button', onclick: (e) => ask(e.target, { act: 'part' }, (r) => playable(out, r)) },
              'Play it',
            )
          : null,
        d.live && has
          ? el(
              'button',
              { type: 'button', onclick: (e) => ask(e.target, { act: 'part', join: true }, (r) => playable(out, r)) },
              'Play the join with the next',
            )
          : null,
        d.live && has
          ? el(
              'button',
              {
                type: 'button',
                onclick: (e) =>
                  ask(e.target, { act: 'part' }, (r) => {
                    if (out.stop) out.stop();
                    out.replaceChildren(spectrogram(r));
                  }),
              },
              'Its spectrogram',
            )
          : null,
        d.live && has && s && s.base
          ? el(
              'button',
              {
                type: 'button',
                onclick: (e) => ask(e.target, { act: 'compare', base: s.base }, (r) => compared(out, r)),
              },
              "Compare with Twitch's",
            )
          : null,
        v.vodId && p.start !== undefined
          ? el(
              'a',
              {
                href: `https://www.twitch.tv/videos/${v.vodId}?t=${clock(p.start)}`,
                target: '_blank',
                rel: 'noreferrer',
              },
              'Open on Twitch here',
            )
          : null,
        link('Its traces', () => list.set(traces.filter((l) => l.seg === p.num))),
        msg,
      ),
      out,
      p.asked
        ? table(
            [
              ['File asked', (a) => a.source],
              ['Answer', (a) => a.answer],
              ['From', (a) => a.from || ''],
              ['Took', (a) => span(a.ms), 'num'],
            ],
            p.asked,
          )
        : '',
      el(
        'details',
        { class: 'fold' },
        el('summary', null, 'Step by step'),
        storyOf(traces, p.num, (l) => list.set([l])),
      ),
    );
  };
  const drawMap = () => {
    const n = {};
    for (const p of parts) n[p.state] = (n[p.state] || 0) + 1;
    map.replaceChildren(
      parts.length
        ? el(
            'div',
            null,
            el(
              'div',
              { class: 'legend' },
              Object.entries(PART_STATES)
                .filter(([k]) => n[k])
                .map(([k, t]) => el('span', null, el('i', { class: `cell ${k}` }, STATE_MARK[k]), `${t} ${num(n[k])}`)),
            ),
            el(
              'div',
              { class: 'cells' },
              parts.map((p, i) =>
                el(
                  'button',
                  {
                    type: 'button',
                    class: `cell ${p.state}${i && parts[i - 1].num !== p.num - 1 ? ' apart' : ''}`,
                    title: `Part ${p.num}${p.start !== undefined ? ` at ${clock(p.start)}` : ''}: ${PART_STATES[p.state]}${p.from ? ` from ${qualityName(p.from)}` : ''}`,
                    'aria-label': `Part ${p.num}: ${PART_STATES[p.state]}`,
                    onclick: () => drawPart(p),
                  },
                  STATE_MARK[p.state],
                ),
              ),
            ),
          )
        : muted('No muted part was checked in this log.'),
    );
  };
  const drawTime = () => {
    const rows = timeline(v, traces, bgLines(d, { vodExact: key }));
    time.replaceChildren(
      rows.length
        ? el(
            'ol',
            { class: 'timeline' },
            rows.map((r) =>
              el(
                'li',
                { class: r.bad ? 'bad' : null },
                el('span', { class: 't' }, when(r.t)),
                el('span', null, r.text),
                el('span', { class: 'muted' }, r.ms ? span(r.ms) : ''),
              ),
            ),
          )
        : muted('Nothing recorded.'),
    );
  };

  const record = app.archive.find((r) => r.vodId === v.vodId),
    deadline = record && v.savedParts < (v.restorable || 0) && deadlineWords(app, record, d.live ? Date.now() : d.now);
  const closer = el('div', { id: 'closer' }),
    more = el('div'),
    alone = v.vodId && leftAlone(d, [v]).find((x) => x.vodId === v.vodId);

  const last = (name) => (s && s[name].length ? s[name][s[name].length - 1] : null);
  const auto = last('auto'),
    mine = findings(Object.assign({}, d, { runs: [] })).filter((f) => f.vod === key);
  box.append(
    el(
      'div',
      { class: 'detail-head' },
      link('← All VODs', () => app.go('vods')),
      el('h2', null, vodName(v)),
      badge(RESULTS[v.result], KIND[v.result]),
    ),
    el(
      'p',
      { class: 'muted' },
      [
        v.vodId && `VOD ${v.vodId}`,
        key,
        s && s.container && `${s.container.toUpperCase()} files`,
        s && s.qualities && s.qualities.join(', '),
      ]
        .filter(Boolean)
        .join(' · '),
    ),
    el(
      'div',
      { class: 'row-actions', id: 'vodActions' },
      d.live
        ? [
            act('Check again', { act: 'check' }, 'Asks Twitch which parts are still there. Saves nothing.', saved),
            act(
              'Check again, forgetting deletions',
              { act: 'check', forget: true },
              'Also asks about the files remembered as deleted.',
              saved,
            ),
            act('Save now', { act: 'save' }, 'Checks and saves every restorable part now.', saved),
            v.savedParts ? act('Compress now', { act: 'compress' }, 'Makes its saved parts smaller.') : null,
            v.savedParts
              ? act(
                  'Check the saved sound',
                  { act: 'sound' },
                  'Decodes every saved part and looks at the joins. Can take a minute.',
                  () => 'done, see Saved sound',
                )
              : null,
          ]
        : null,
      el(
        'button',
        {
          type: 'button',
          title:
            'Which parts were muted and which files Twitch had, for the simulated-VOD tests. No sound, title or channel.',
          onclick: () => {
            const f = testFileOf(v, traces);
            download(
              `vod-test-${f.parts}-parts-${f.muted.length}-muted.json`,
              JSON.stringify(f, null, 1),
              'application/json',
            );
          },
        },
        'Make a test file',
      ),
      link('Open in Trace', () => app.go('trace', { vod: key })),
      v.vodId
        ? el(
            'a',
            { href: `https://www.twitch.tv/videos/${v.vodId}`, target: '_blank', rel: 'noreferrer' },
            'Open on Twitch',
          )
        : null,
      says,
    ),
    el(
      'section',
      { class: 'cards' },
      card('Muted parts', num(v.muted), v.restorable == null ? '' : `${num(v.restorable)} restorable`),
      card('Saved', num(v.savedParts), v.saved && v.saved.bytes ? size(v.saved.bytes) : '', v.savedParts ? 'good' : ''),
      card('Gone before the first check', num(v.goneFirst), 'already deleted by Twitch', v.goneFirst ? 'warn' : ''),
      card('Lost', num(v.lost), 'deleted between two checks', v.lost ? 'bad' : ''),
      s ? card('Downloaded', size(s.bytes), `${num(requestsOf(s))} requests`) : null,
      deadline ? card('What is left on Twitch', deadline.text, deadline.why, deadline.level) : null,
      auto
        ? card(
            'Last auto-save',
            span(lengthsOf(auto).ms),
            `checking ${span(lengthsOf(auto).check)}, saving ${span(lengthsOf(auto).save)}`,
          )
        : null,
    ),
    vodTools(app, v, () => traces),
    alone && alone.reason
      ? el(
          'div',
          { class: 'notice info', id: 'alone' },
          `Auto-save leaves this VOD alone: ${alone.reason === 'deleted' ? 'you deleted its saved sound' : 'you watched it whole'} (${[when(alone.at), share(alone) && `${share(alone)} watched`].filter(Boolean).join(', ')}). `,
          d.live ? allowAgain(app, alone, () => app.openVod(key)) : '',
        )
      : '',
    mine.length
      ? el(
          'ul',
          { class: 'findings' },
          mine.map((f) =>
            el(
              'li',
              null,
              badge(
                f.level === 3 ? 'Serious' : f.level === 2 ? 'Look' : 'Note',
                f.level === 3 ? 'bad' : f.level === 2 ? 'warn' : '',
              ),
              el('div', null, el('b', null, f.title), ` ${f.text}`),
              f.filter ? link('Show', () => app.go('trace', f.filter)) : null,
            ),
          ),
        )
      : '',
    d.live ? jobInspector(app, key) : '',
    leftOverTime(app, v) || '',
    el('h2', null, 'Muted parts'),
    part,
    map,
    closer,
    el('h2', null, 'Playback'),
    played,
    more,
    el(
      'div',
      { class: 'cols' },
      el('section', null, el('h2', null, 'Timeline'), time),
      s && s.bytes
        ? el(
            'section',
            null,
            el('h2', null, 'Downloaded, by quality'),
            bars(
              Object.entries(s.bytesBy)
                .sort((a, b) => b[1] - a[1])
                .map(([q, b]) => ({ label: qualityName(q), value: b, text: size(b) })),
            ),
            el('h2', null, 'Requests'),
            table(
              [
                ['Kind', ([k]) => k],
                [
                  'Answers',
                  ([, x]) =>
                    Object.entries(x)
                      .map(([st, n]) => `${st} × ${num(n)}`)
                      .join(', '),
                ],
              ],
              Object.entries(s.kinds),
            ),
          )
        : null,
    ),
    v.checks.length
      ? [
          el('h2', null, 'Checks'),
          table(
            [
              ['When', (c) => when(c.at)],
              [
                'By',
                (c) =>
                  [c.where || (c.auto ? 'auto-save' : 'player'), qualityName(c.quality)].filter(Boolean).join(', '),
              ],
              [
                'After the stream',
                (c) => (c.live || (c.endedAt && c.at < c.endedAt) ? 'live' : c.endedAt ? span(c.at - c.endedAt) : ''),
              ],
              ['Since the one before', (c) => (c.gap ? span(c.gap) : 'first')],
              ['Restorable', (c) => `${c.restorable} of ${c.muted}`, 'num'],
              ['Already deleted', (c) => num(c.firstDeleted), 'num'],
              ['Lost', (c) => (c.lost ? el('b', { class: 'bad' }, num(c.lost)) : '0'), 'num'],
            ],
            v.checks.slice().reverse(),
          ),
        ]
          .flat()
          .reduce((f, x) => (f.append(x), f), el('div'))
      : '',
    sound,
    el('h2', null, 'Its traces'),
    list.el,
  );
  const checked = d.tools.filter((t) => t.tool === 'sound check' && t.vod === key && t.result && !t.error).pop();
  if (checked) drawSound(checked);
  drawTime();
  (async () => {
    const r = await d.query({ vodExact: key, limit: 60000 });
    traces = r.lines;
    let stored = (d.parts && d.parts[key]) || [];
    let known = !!d.page && (v.savedParts === 0 || stored.length > 0);
    if (d.live && v.savedParts)
      try {
        stored = (await devAsk({ act: 'parts', vod: key })).parts;
        known = true;
      } catch (e) {}
    parts = partMap(
      traces.slice().sort((a, b) => a.t - b.t),
      stored,
      v.result === 'saved',
      known,
    );
    drawMap();
    drawTime();
    drawPlayback(played, traces, (l) => list.set(l));
    const buffer = v.vodId
      ? (await d.query({ stages: ['buffer'], words: v.vodId, limit: 2000 })).lines.filter(
          (l) => l.data && String(l.data.vodId) === String(v.vodId),
        )
      : [];
    more.replaceChildren(
      ...[errorsAround(app, traces.concat(buffer)), bufferChart(app, buffer, traces), playlists(app, traces)].filter(
        Boolean,
      ),
    );
    closer.replaceChildren(
      ...[strip(app, v, parts, traces), downloads(app, v, traces), drift(traces), loudness(app, v, parts)].filter(
        Boolean,
      ),
    );
    list.set(
      traces
        .filter((l) => !isSelection(l))
        .concat(decisionLines(d, v.vodId))
        .sort((a, b) => b.t - a.t),
    );
    if (r.error) says.textContent = r.error;
  })();
  return {
    el: box,
    say: (t) => {
      says.textContent = t;
    },
  };
}

// Playback: one sitting at a time.
const GIVEN_CLS = { untouched: 'other', original: 'check', other: 'save', saved: 'compress', muted: 'sleep' };
const ROWS = 400;
/** A playback event in words. */
const eventText = (e) =>
  (
    ({
      quality: () => `Quality: ${qualityName(e.from)} to ${qualityName(e.to)}`,
      jump: () =>
        `${Math.abs(e.to - e.from) < NUDGE_SEC ? 'The player moved itself' : 'Jumped'} from ${clock(e.from)} to ${clock(e.to)}`,
      start: () => (e.over === false ? 'Never started' : 'Started'),
      wait: () => (e.over === false ? 'Stood still, and never went on' : 'Stood still, waiting for data'),
      pause: () => 'Paused',
      speed: () => `Speed ${e.rate}`,
      end: () => 'Played to the end',
      error: () => `Error: ${e.message}`,
    })[e.kind] || (() => e.kind)
  )();
/** Draws a VOD's playback: its events over time. */
function drawPlayback(box, traces, show) {
  const all = sittings(traces);
  if (!all.length) {
    box.replaceChildren(muted('Not played since this was recorded.'));
    return;
  }
  const body = el('div');
  const draw = (s) => {
    const n = countsOf(s),
      per = [...stretches(s)],
      of = (k) => s.events.filter((e) => e.kind === k);
    const kinds = Object.keys(GIVEN).filter((k) => s.parts.some((p) => p.kind === k));
    const places = per
      .flatMap(([, b]) => b.flatMap((x) => [x.from, x.to]))
      .concat(s.events.map((e) => e.at))
      .filter((x) => x >= 0);
    const from = Math.min(...places),
      to = Math.max(...places, from + 60);
    const thin = (e, cls) => ({
      cls,
      from: e.at * 1000,
      to: e.at * 1000 + 1,
      tip: `${when(e.t)}, at ${clock(e.at)}: ${eventText(e)}${e.ms ? ` (${span(e.ms)})` : ''}`,
    });
    const lane = (label, list, cls = 'ink') =>
      list.length ? [{ label, bars: list.filter((e) => e.at >= 0).map((e) => thin(e, cls)) }] : [];
    body.replaceChildren(
      el(
        'section',
        { class: 'cards' },
        card('Parts given', num(n.parts), `${num(n.changed)} with sound put in, ${num(n.muted)} played muted`),
        card(
          'Stood still',
          plural(n.waits, 'time'),
          n.waits ? `${span(n.waitMs)} in all, longest ${span(n.longest)}` : '',
          n.longest > 5000 ? 'warn' : '',
        ),
        card('Jumps', num(n.jumps), n.nudges ? `and ${num(n.nudges)} small ones by the player` : ''),
        card('Quality changes', num(n.qualities)),
        card('Errors', num(n.errors), '', n.errors ? 'bad' : ''),
      ),
      places.length
        ? el(
            'div',
            { id: 'playChart' },
            legend(kinds.map((k) => [GIVEN_CLS[k], GIVEN[k]])),
            lanes(
              [
                ...per.map(([q, b]) => ({
                  label: qualityName(q),
                  bars: b.map((x) => ({
                    cls: GIVEN_CLS[x.kind],
                    from: x.from * 1000,
                    to: x.to * 1000,
                    tip: `${x.parts[0] === x.parts[1] ? `Part ${x.parts[0]}` : `Parts ${x.parts[0]} to ${x.parts[1]}`}, ${clock(x.from)} to ${clock(x.to)}: ${GIVEN[x.kind]}`,
                  })),
                })),
                ...lane('Jumps', of('jump')),
                ...lane('Stood still', of('wait')),
                ...lane('Errors', of('error'), 'badbar thin'),
              ],
              { from: from * 1000, to: to * 1000, place: true },
            ),
          )
        : '',
      table(
        [
          ['When', (r) => when(r.t)],
          ['At', (r) => (r.at >= 0 ? clock(r.at) : ''), 'num'],
          [
            'What',
            (r) =>
              r.kind === 'parts'
                ? `${r.n > 1 ? `Parts ${r.parts[0]} to ${r.parts[1]}` : `Part ${r.parts[0]}`}: ${r.stopped ? 'the player stopped asking' : r.bad ? `${GIVEN[r.part]}, answer ${r.status}` : GIVEN[r.part]}`
                : r.kind === 'error'
                  ? el('b', { class: 'bad' }, eventText(r))
                  : eventText(r),
          ],
          ['Quality', (r) => (r.kind === 'parts' ? qualityName(r.q) : '')],
          ['Took', (r) => (r.ms >= 0 && r.ms !== undefined ? span(r.ms) : ''), 'num'],
          [
            'How',
            (r) =>
              r.kind === 'error' || (r.kind === 'parts' && r.part !== 'untouched')
                ? r.how
                : [r.kind === 'start' && 'since the page was opened', r.hidden && 'tab in the background']
                    .filter(Boolean)
                    .join(', '),
            'title',
          ],
        ],
        s.rows.slice(-ROWS).reverse(),
        {
          onrow: (r) => show(traces.filter((l) => l.stage === 'play' && l.seg >= r.parts[0] && l.seg <= r.parts[1])),
          can: (r) => r.kind === 'parts',
        },
      ),
      s.rows.length > ROWS ? muted(`The last ${num(ROWS)} of ${num(s.rows.length)} lines.`) : '',
    );
  };
  const pick = el(
    'select',
    { id: 'sitting', 'aria-label': 'Sitting', onchange: () => draw(all[pick.value]) },
    all.map((s, i) =>
      el(
        'option',
        { value: i },
        `${when(s.from)}, ${span(s.to - s.from)}, ${plural(s.parts.length, 'part')}${s.events.some((e) => e.kind === 'error') ? ', with an error' : ''}`,
      ),
    ),
  );
  box.replaceChildren(
    el(
      'p',
      { class: 'muted' },
      'What the player was given, by place in the VOD, and what it did with it. The newest first below; click parts for their traces.',
    ),
    all.length > 1
      ? el('div', { class: 'filters' }, pick)
      : el('p', null, `${when(all[0].from)}, for ${span(all[0].to - all[0].from)}`),
    body,
  );
  draw(all[0]);
}

// Sound.
let playing = null;
/** A part's sound wave (with its join marked). */
function wave(peaks, seconds, joinAt) {
  const W = 600,
    H = 60,
    top = Math.max(0.02, ...peaks);
  const path = peaks
    .map((p, i) => `M${((i + 0.5) * W) / peaks.length} ${H / 2 - (p / top) * 28}V${H / 2 + (p / top) * 28 + 0.5}`)
    .join('');
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'wave');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Waveform, ${seconds.toFixed(1)} s`);
  const add = (d, c) => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', c);
    svg.append(p);
  };
  add(path, 'w');
  if (joinAt != null) add(`M${(joinAt / seconds) * W} 0V${H}`, 'join');
  return svg;
}
/** A part's decoded sound (`r.pcm`), with a button to play it, in `out`. */
export function playable(out, r) {
  const raw = atob(r.pcm),
    n = raw.length / 2 / r.channels;
  const ctx = playing || (playing = new AudioContext());
  const buf = ctx.createBuffer(r.channels, n, r.rate);
  for (let c = 0; c < r.channels; c++) {
    const x = buf.getChannelData(c);
    for (let i = 0; i < n; i++) {
      const o = (i * r.channels + c) * 2;
      x[i] = (((raw.charCodeAt(o) | (raw.charCodeAt(o + 1) << 8)) << 16) >> 16) / 32768;
    }
  }
  let node = null;
  const b = el('button', { type: 'button' }, 'Stop');
  const stop = () => {
    if (node) {
      node.onended = null;
      node.stop();
      node = null;
    }
    b.textContent = 'Play again';
  };
  const play = () => {
    ctx.resume();
    node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    node.onended = () => {
      node = null;
      b.textContent = 'Play again';
    };
    node.start();
    b.textContent = 'Stop';
  };
  b.addEventListener('click', () => (node ? stop() : play()));
  if (out.stop) out.stop();
  out.stop = stop;
  out.replaceChildren(
    wave(r.peaks, r.seconds, r.joinAt),
    el(
      'div',
      { class: 'row-actions' },
      b,
      el(
        'span',
        { class: 'muted' },
        [
          `${r.seconds.toFixed(2)} s`,
          `${r.rate / 1000} kHz`,
          r.loudness < 1e-4 ? 'silent' : '',
          r.joinAt != null
            ? `the line is the join, at ${r.joinAt.toFixed(2)} s${r.hole ? ': there is a short silence there' : ''}`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    ),
  );
  play();
}
/** A saved part's sound next to Twitch's: same or different, and both waves. */
function compared(out, r) {
  if (out.stop) out.stop();
  const same = r.correlation > 0.95 && Math.abs(r.levelDb) < 1;
  out.replaceChildren(
    el(
      'p',
      null,
      badge(r.quiet ? 'Too quiet to tell' : same ? 'Same sound' : 'Different', r.quiet ? '' : same ? 'good' : 'bad'),
      ` ${(r.correlation * 100).toFixed(1)}% alike, level ${r.levelDb > 0 ? '+' : ''}${r.levelDb} dB, shifted by ${((1000 * r.shift) / r.rate).toFixed(1)} ms (from Twitch's ${r.original})`,
    ),
    el('span', { class: 'muted' }, 'Saved'),
    wave(r.peaks[0], (r.frames[0] * 1024) / r.rate),
    el('span', { class: 'muted' }, "Twitch's"),
    wave(r.peaks[1], (r.frames[1] * 1024) / r.rate),
  );
}
