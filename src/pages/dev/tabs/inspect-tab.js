// Dev page: closer looks on a VOD's page: its muted blocks on a strip of the
// whole VOD, what was downloaded to save it, its sound's clock, its loudness
// and spectrogram, each player error with the parts around it, a part's story.
import { PART_STATES, RESULTS } from '../../../dev/analysis/findings/vods.js';
import { offTime, whyLost } from '../../../dev/analysis/causes.js';
import { blocksOf, clockDrift, downloadsOf, partStory } from '../../../dev/analysis/inspect.js';
import { sittings, stretches } from '../../../dev/analysis/playback.js';
import { vodReport } from '../../../dev/analysis/report.js';
import { devAsk } from '../data/data.js';
import { lanes } from '../kit/charts.js';
import { lineChart } from '../kit/graphs.js';
import { noteOn } from '../data/notes.js';
import {
  badge,
  clock,
  copy,
  el,
  fill,
  hms,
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

const CLS = {
  saved: 'save',
  compressed: 'compress',
  removed: 'other',
  restorable: 'check',
  failed: 'badbar',
  gone: 'sleep',
  skipped: 'other',
};
/** A bucket's part states in words. */
const say = (b) =>
  Object.entries(b.states)
    .map(([k, n]) => `${PART_STATES[k].toLowerCase()} ${num(n)}`)
    .join(', ');

/** Copy, export and note, for a VOD; and why its sound was lost. */
export function vodTools(app, v, traces) {
  const r = app.archive.find((x) => x.vodId === v.vodId),
    why = r && whyLost(r, offTime(app.d));
  return el(
    'div',
    null,
    why ? el('p', { id: 'whyLost' }, el('b', null, 'Why sound was lost: '), why.text) : null,
    el(
      'div',
      { class: 'row-actions' },
      link('Copy for a bug report', (e) => {
        const bad = traces().filter((l) => /fail|error|not saved/i.test(l.text));
        return copy(
          e.target,
          vodReport(app.d, v, (bad.length ? bad : traces()).slice(-15), why ? why.text : RESULTS[v.result]),
        );
      }),
      link('Export only this VOD', () => app.exportOnly({ vods: [v.key], title: vodName(v).slice(0, 80) })),
      noteOn(app, { kind: 'vod', vod: v.key, t: v.endedAt || v.last, title: vodName(v) }),
    ),
  );
}

/** The whole VOD on a strip, and its muted blocks. */
export function strip(app, v, parts, traces) {
  const blocks = blocksOf(parts).filter((b) => b.start >= 0);
  if (!blocks.length) return null;
  const box = el('div', { id: 'strip' }),
    rec = (app.d.autoState && app.d.autoState.vods && app.d.autoState.vods[v.vodId]) || {},
    seen = (app.d.watched && app.d.watched[v.vodId] && app.d.watched[v.vodId].played) || [];
  const listed = traces
      .filter((l) => l.stage === 'playlist' && l.data && l.data.durationSec)
      .reduce((n, l) => Math.max(n, l.data.durationSec), 0),
    last = blocks[blocks.length - 1],
    end = Math.max(listed, rec.length || 0, last.start + last.seconds, 60);
  const given = sittings(traces).flatMap((s) => [...stretches(s)].flatMap(([, b]) => b));
  let at = [0, end];
  /** Parts of the same state that follow each other, as one bar. */
  const runs = (want) => {
    const out = [];
    for (const p of parts) {
      if (!(p.start >= 0) || !want(p)) continue;
      const x = out[out.length - 1],
        to = p.start + (p.duration || 10);
      if (x && x.state === p.state && x.nums[1] === p.num - 1) {
        x.to = to;
        x.nums[1] = p.num;
      } else out.push({ state: p.state, from: p.start, to, nums: [p.num, p.num] });
    }
    return out;
  };
  const draw = () => {
    const [from, to] = at,
      inside = (b) => b.to > from && b.from < to,
      bar = (b, cls, tip, onclick) => ({ cls, from: b.from * 1000, to: b.to * 1000, tip, onclick });
    const state = (label, want) => {
      const list = runs(want).filter(inside);
      return list.length
        ? [
            {
              label,
              bars: list.map((b) =>
                bar(
                  b,
                  CLS[b.state],
                  `${b.nums[0] === b.nums[1] ? `Part ${b.nums[0]}` : `Parts ${b.nums[0]} to ${b.nums[1]}`}, at ${clock(b.from)}: ${PART_STATES[b.state].toLowerCase()}`,
                ),
              ),
            },
          ]
        : [];
    };
    const whole = blocks.map((b) => Object.assign({ from: b.start, to: b.start + b.seconds }, { b })).filter(inside),
      zoom = (b) => () => {
        const pad = Math.max(30, b.seconds * 0.3);
        at = [Math.max(0, b.start - pad), Math.min(end, b.start + b.seconds + pad)];
        draw();
      };
    const middle = (from + to) / 2,
      scale = (k) => () => {
        const half = Math.max(30, ((to - from) / 2) * k),
          a = Math.max(0, middle - half);
        at = [a, Math.min(end, a + half * 2)];
        draw();
      },
      move = (k) => () => {
        const w = to - from,
          a = Math.max(0, Math.min(end - w, from + k * w));
        at = [a, a + w];
        draw();
      };
    fill(
      box,
      el(
        'div',
        { class: 'detail-head' },
        el('h2', null, 'Along the VOD'),
        el('span', { class: 'muted' }, from || to < end ? `${clock(from)} to ${clock(to)}` : clock(end)),
        el(
          'span',
          { class: 'row-actions' },
          link('Closer', scale(0.5)),
          from || to < end
            ? [
                link('Wider', scale(2)),
                link('Earlier', move(-0.5)),
                link('Later', move(0.5)),
                link('All of it', () => {
                  at = [0, end];
                  draw();
                }),
              ]
            : null,
        ),
      ),
      legend([
        ['ink', 'Muted by Twitch'],
        ['compress', 'Saved'],
        ['check', 'Restorable'],
        ['sleep', 'Deleted'],
        ...(seen.length ? [['other', 'Watched']] : []),
      ]),
      lanes(
        [
          {
            label: 'Muted',
            bars: whole.map((x) =>
              bar(
                x,
                'ink',
                `${plural(x.b.n, 'part')}, ${clock(x.from)} for ${hms(x.b.seconds * 1000)}: ${say(x.b)}. Click to look closer`,
                zoom(x.b),
              ),
            ),
          },
          ...state('Saved', (p) => p.state === 'saved' || p.state === 'compressed' || p.state === 'removed'),
          ...state('Not saved', (p) => p.state === 'restorable' || p.state === 'failed'),
          ...state('Deleted', (p) => p.state === 'gone'),
          ...(given.filter(inside).length
            ? [
                {
                  label: 'Given to the player',
                  bars: given.filter(inside).map((b) => bar(b, 'check', `${clock(b.from)} to ${clock(b.to)}`)),
                },
              ]
            : []),
          ...(seen.length
            ? [
                {
                  label: 'Watched',
                  bars: seen
                    .map(([a, b]) => ({ from: a, to: b }))
                    .filter(inside)
                    .map((b) => bar(b, 'other', `Watched ${clock(b.from)} to ${clock(b.to)}`)),
                },
              ]
            : []),
        ],
        { from: from * 1000, to: to * 1000, place: true },
      ),
      el(
        'details',
        { class: 'fold' },
        el(
          'summary',
          null,
          `${plural(blocks.length, 'muted block')}, ${hms(blocks.reduce((n, b) => n + b.seconds, 0) * 1000)} in all`,
        ),
        table(
          [
            ['Starts', (b) => clock(b.start)],
            ['Parts', (b) => `${b.from} to ${b.to}`],
            ['How many', (b) => num(b.n), 'num'],
            ['Lasts', (b) => hms(b.seconds * 1000), 'num'],
            ['Still there or saved', (b) => num(b.n - b.gone), 'num'],
            ['Deleted', (b) => (b.gone ? badge(`${num(b.gone)}${b.gone === b.n ? ', all' : ''}`, 'gone') : ''), 'num'],
            ['Size', (b) => size(b.bytes), 'num'],
          ],
          blocks,
          { onrow: (b) => zoom(b)() },
        ),
        muted('Twitch mutes 3 minutes at a time: blocks are often a multiple of 18 parts.'),
      ),
    );
  };
  draw();
  return box;
}

/** Where the downloaded data went. */
export function downloads(app, v, traces) {
  const x = downloadsOf(traces),
    sub = v.stat && v.stat.qualities;
  if (!x.rows.length) return null;
  return el(
    'div',
    { id: 'downloads' },
    el('h2', null, 'What was downloaded to save it'),
    el(
      'p',
      null,
      `${size(x.down)} downloaded for ${size(x.stored)} of sound: ${Math.round((100 * x.stored) / Math.max(1, x.down))}% was of use${v.saved && v.saved.bytes ? `, ${size(v.saved.bytes)} once compressed` : ''}.`,
    ),
    table(
      [
        ['From', (r) => qualityName(r.from)],
        ['Parts', (r) => num(r.parts), 'num'],
        ['Downloaded', (r) => size(r.down), 'num'],
        ['Kept as sound', (r) => size(r.stored), 'num'],
        ['Per part', (r) => `${size(r.down / r.parts)} for ${size(r.stored / r.parts)}`, 'num'],
        [
          'Why that file',
          (r) =>
            Object.entries(r.why)
              .sort((a, b) => b[1] - a[1])
              .map(([t, n]) => `${t} (${num(n)})`)
              .join(', '),
        ],
      ],
      x.rows,
    ),
    sub && sub.length ? muted(`Qualities this VOD was played in: ${sub.map(qualityName).join(', ')}.`) : null,
  );
}

/** Does the sound follow the picture. */
export function drift(traces) {
  const list = clockDrift(traces);
  if (list.length < 3) return null;
  const off = list.filter((x) => Math.abs(x.off) > 60),
    most = Math.max(100, ...list.map((x) => Math.abs(x.off))),
    pts = list.flatMap((x, i) => [
      ...(i && x.num !== list[i - 1].num + 1 ? [{ x: x.at, y: null }] : []),
      { x: x.at, y: x.off + most, tip: `Part ${x.num}, at ${clock(x.at)}: ${x.off > 0 ? '+' : ''}${x.off} ms` },
    ]),
    end = list[list.length - 1].at,
    step = Math.max(600, Math.ceil(end / 6 / 600) * 600),
    ticks = [];
  for (let t = Math.ceil(list[0].at / step) * step; t <= end; t += step) ticks.push([t, clock(t)]);
  return el(
    'div',
    { id: 'drift' },
    el('h2', null, 'Does the sound follow the picture?'),
    el(
      'p',
      null,
      off.length ? badge(`${plural(off.length, 'part')} off by over 60 ms`, 'warn') : badge('Yes', 'good'),
      ` From ${plural(list.length, 'saved part')} in MPEG-TS: the time written in the sound, against its place in the VOD.`,
    ),
    lineChart([{ cls: 'check', name: 'ms', dots: list.length < 120, points: pts }], {
      x: { from: list[0].at, to: Math.max(end, list[0].at + 1), ticks },
      y: { most: 2 * most, fmt: (n) => `${Math.round(n - most)} ms` },
      label: 'Distance between the sound and its place',
    }),
  );
}

/**
 * Every saved part's loudness, read one by one when asked for (a part that
 * can't be read is one part less).
 */
export function loudness(app, v, parts) {
  const saved = parts.filter((p) => p.state === 'saved' || p.state === 'compressed');
  if (!app.d.live || saved.length < 3) return null;
  const out = el('div'),
    MOST = 120,
    step = Math.max(1, saved.length / MOST),
    picked = saved.length <= MOST ? saved : Array.from({ length: MOST }, (_, i) => saved[Math.floor(i * step)]);
  const go = el(
    'button',
    {
      type: 'button',
      onclick: async () => {
        go.disabled = true;
        const got = [];
        for (const [i, p] of picked.entries()) {
          if (!out.isConnected) return;
          go.textContent = `Reading ${i + 1} of ${picked.length}…`;
          try {
            const r = await devAsk({ act: 'part', vod: v.key, num: p.num });
            got.push({ p, db: 20 * Math.log10(Math.max(1e-5, r.loudness)) });
          } catch (e) {}
        }
        go.textContent = 'Read again';
        go.disabled = false;
        if (!got.length) {
          fill(out, muted('None could be read.'));
          return;
        }
        const quiet = got.filter((x) => x.db < -70),
          mid = got.map((x) => x.db).sort((a, b) => a - b)[Math.floor(got.length / 2)],
          odd = got.filter((x) => x.db >= -70 && Math.abs(x.db - mid) > 15);
        fill(
          out,
          lineChart(
            [
              {
                cls: 'save',
                name: 'Loudness',
                dots: true,
                points: got.map((x, i) => ({
                  x: i,
                  y: Math.max(0, x.db + 80),
                  tip: `Part ${x.p.num}${x.p.start >= 0 ? `, at ${clock(x.p.start)}` : ''}: ${x.db.toFixed(1)} dB`,
                })),
              },
            ],
            {
              x: {
                from: 0,
                to: Math.max(1, got.length - 1),
                ticks: [0, 0.25, 0.5, 0.75]
                  .map((f) => Math.floor(f * (got.length - 1)))
                  .filter((i, k, a) => a.indexOf(i) === k)
                  .map((i) => [i, `#${got[i].p.num}`]),
              },
              y: { most: 80, fmt: (n) => `${n - 80} dB` },
              label: 'Loudness of the saved parts',
            },
          ),
          muted(
            `${quiet.length ? `${plural(quiet.length, 'part')} silent: ${quiet.map((x) => x.p.num).join(', ')}. ` : 'No silent part. '}${odd.length ? `Over 15 dB away from the usual ${mid.toFixed(0)} dB: ${odd.map((x) => x.p.num).join(', ')}.` : ''}`,
          ),
        );
      },
    },
    `Read ${picked.length < saved.length ? `${picked.length} of its ${num(saved.length)} parts` : plural(saved.length, 'part')}`,
  );
  return el(
    'div',
    { id: 'loudness' },
    el('h2', null, 'Loudness along the VOD'),
    el('div', { class: 'row-actions' }, go),
    out,
  );
}

/** A part's sound as a picture: time across, pitch up, the louder the darker. */
export function spectrogram(r) {
  const raw = atob(r.pcm),
    n = Math.floor(raw.length / 2 / r.channels),
    N = 1024,
    half = 192,
    cols = Math.min(600, Math.floor((n - N) / 256)),
    x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * r.channels * 2;
    x[i] = (((raw.charCodeAt(o) | (raw.charCodeAt(o + 1) << 8)) << 16) >> 16) / 32768;
  }
  if (cols < 2) return muted('Too short.');
  const canvas = el('canvas', {
      width: cols,
      height: half,
      class: 'spectro',
      role: 'img',
      'aria-label': 'Spectrogram',
    }),
    g = canvas.getContext('2d'),
    img = g.createImageData(cols, half),
    dark = matchMedia('(prefers-color-scheme: dark)').matches,
    re = new Float32Array(N),
    im = new Float32Array(N);
  for (let c = 0; c < cols; c++) {
    const at = Math.floor((c * (n - N)) / (cols - 1));
    for (let i = 0; i < N; i++) {
      re[i] = x[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
      im[i] = 0;
    }
    fft(re, im);
    for (let y = 0; y < half; y++) {
      const b = Math.floor((y / half) * (N / 2)),
        db = 20 * Math.log10(Math.hypot(re[b], im[b]) / (N / 4) + 1e-7),
        v = Math.max(0, Math.min(1, (db + 100) / 80)),
        p = 4 * ((half - 1 - y) * cols + c),
        k = dark ? v : 1 - v;
      img.data.set(
        [dark ? 40 * k : 255 * k, dark ? 150 * k + 20 : 120 + 135 * k, dark ? 255 * k + 20 : 215 + 40 * k, 255],
        p,
      );
    }
  }
  g.putImageData(img, 0, 0);
  return el(
    'figure',
    { class: 'spectro-box' },
    canvas,
    el(
      'figcaption',
      { class: 'muted' },
      `${(n / r.rate).toFixed(1)} s across, 0 to ${Math.round(r.rate / 2000)} kHz up. ${r.joinAt ? `The join is at ${r.joinAt.toFixed(2)} s. ` : ''}A clean cut across all pitches is a hole; nothing above a pitch is the encoder's limit.`,
    ),
  );
}
/** An FFT, in place, of `re` and `im` (lengths a power of 2). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(a * k),
          s = Math.sin(a * k),
          p = i + k,
          q = p + len / 2,
          r = re[q] * c - im[q] * s,
          t = re[q] * s + im[q] * c;
        re[q] = re[p] - r;
        im[q] = im[p] - t;
        re[p] += r;
        im[p] += t;
      }
  }
}

/** A part, step by step. */
export const storyOf = (traces, num, show) => {
  const list = partStory(traces, num);
  return list.length
    ? table(
        [
          ['When', (x) => when(x.t)],
          ['', (x) => x.stage],
          ['What', (x) => (x.bad ? el('b', { class: 'bad' }, x.what) : x.what)],
          ['Because', (x) => x.why, 'title'],
        ],
        list,
        { onrow: (x) => show(x.l) },
      )
    : muted('No trace of this part.');
};

/** Each player error, with what it was given just before. */
export function errorsAround(app, traces) {
  const errors = traces.filter((l) => l.data && l.data.playerError).sort((a, b) => b.t - a.t);
  if (!errors.length) return null;
  return el(
    'div',
    { id: 'playerErrors' },
    el('h2', null, 'When the player failed'),
    errors.slice(0, 5).map((e) => {
      const d = e.data,
        given = traces
          .filter((l) => l.stage === 'play' && typeof l.seg === 'number' && l.t <= e.t + 500 && l.t > e.t - 12e4)
          .sort((a, b) => b.t - a.t)
          .slice(0, 8);
      return el(
        'section',
        null,
        el(
          'p',
          null,
          badge('Error', 'bad'),
          ` ${when(e.t)}${d.atSec >= 0 ? `, at ${clock(d.atSec)}` : ''}: ${d.message || e.text} `,
          link('What was happening then?', () => app.go('moment', String(e.t))),
        ),
        given.length
          ? table(
              [
                ['Before it', (l) => span(Math.max(0, e.t - l.t)), 'num'],
                ['Part', (l) => l.seg, 'num'],
                ['Quality', (l) => qualityName(l.q)],
                ['Container', (l) => l.data.container || ''],
                ['Given', (l) => l.data.result || l.text, 'title'],
                ['Changed by us', (l) => (l.data.sourceAfter ? badge(String(l.data.sourceAfter), 'warn') : '')],
              ],
              given,
            )
          : muted('Nothing was given to the player in the 2 minutes before.'),
      );
    }),
  );
}
