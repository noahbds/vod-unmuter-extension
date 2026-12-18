// Dev page: the Log and Trace tabs, and the list of traces on a VOD's page.
import { severity } from '../../../dev/analysis/signals.js';
import { api } from '../../page-parts/background-request.js';
import { noteOn } from '../data/notes.js';
import { copy, download, el, link, longList, num, qualityName, select, span, vodName, when } from '../kit/dev-ui.js';

export const STAGES = {
  playlist: 'master and quality playlists: variants, codecs, muted parts, rewrite',
  ssai: 'Twitch VOD SSAI detection and bypass: GQL token swap, weaver master fallback, or unbypassed /v1/vod/ playlists',
  answer: "Twitch's playlists and API replies as text, without tokens or anything about you (click one)",
  check: "each part's check: files asked, answers, verdict; check plan and summary",
  request: 'each request to Twitch: URL, status, headers, time, attempt',
  limit: 'rate limiting: 429/503, Retry-After, parallel requests, waits for room',
  container: 'MP4 or TS per quality, init files (tracks, codecs, timescales)',
  play: 'each part the player asked for: every step, donor, demux and splice details',
  handoff: "a check's download handed straight to saving",
  save: 'saving: plan, downloads, AAC frames, packing, storage, leads and trails',
  compress: 'AAC re-encoding in the storage worker, each stretch and encoder',
  'auto-save': 'auto-save: VOD selection (background), token, playlists, timings',
  'mute-watch':
    "mute watch (background): Twitch's muted seconds every 2 min, the runs it asked for, what their checks found",
  sleep: 'the computer asleep, as noted by the storage worker',
  crash: "uncaught errors in the extension's own code",
  tool: 'what was asked from this page: checks, benchmark, sound and storage checks',
  fault: 'failures made up with the failure switches',
  storage: 'saved sound removed or added, and why; storage calls that stay stuck',
  sound: 'saved parts tested at random after each compression',
  message: "requests between the extension's parts without a good answer",
  lock: 'who held the save and compress locks, when it took long',
  queue: 'checks and downloads running and waiting, memory held, each second',
  buffer: 'seconds the player has in advance',
  conflict: 'other extensions that replace the same browser functions',
};
const KINDS = ['check', 'probe', 'save', 'lead', 'trail', 'play'];
const LEVELS = { debug: 0, log: 1, info: 1, warn: 2, error: 3 };
/** Lines as text, one per line, for copying. */
export const asText = (lines) =>
  lines
    .map(
      (l) =>
        `${new Date(l.t).toISOString().replace('T', ' ').slice(0, 23)} ${l.level === 'trace' ? l.stage : l.level} ${l.where}: ${l.text}`,
    )
    .join('\n');

/** A row's text, with what it says picked out: HTTP answers and verdicts. */
const WORDS =
  /(?<=\b(?:GET|HTTP) )\d{3}\b|\(\d{3}\)|\brestorable from\b|\bdeleted everywhere\b|\bfailed\b|\bnot saved\b/g;
/** The colour of an HTTP status word. */
const toneOf = (w) => {
  const n = Number(w.replace(/\D/g, ''));
  return n
    ? n < 300
      ? 'ok'
      : [403, 404, 410].includes(n)
        ? 'del'
        : 'err'
    : /restorable/.test(w)
      ? 'ok'
      : /deleted/.test(w)
        ? 'del'
        : 'err';
};
/** A line's text with its statuses coloured. */
function colored(text) {
  const out = [];
  let at = 0;
  for (const m of String(text).matchAll(WORDS)) {
    out.push(text.slice(at, m.index), el('b', { class: toneOf(m[0]) }, m[0]));
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out.filter((x) => x !== '');
}
/** A stage's name, coloured. */
const stageName = (k) => el('span', { class: `s st-${k}` }, k);

/**
 * Where in the source a line is written: the build lists every text there is
 * ([file, line, pattern], build.mjs codeMap). The one that says the most wins.
 */
const CODE = typeof __VU_CODE_MAP__ === 'undefined' ? [] : __VU_CODE_MAP__; // eslint-disable-line no-undef
let patterns = null;
/** - (A text put together from two strings: where it begins.) */
export function codeOf(text) {
  if (!patterns)
    patterns = CODE.map(([file, line, p]) => ({
      file,
      line,
      re: new RegExp(`^${p}$`, 's'),
      start: new RegExp(`^${p}`, 's'),
      says: p.replace(/\.\*/g, '').length,
    }));
  const first = String(text).split('\n')[0],
    best = (want) => patterns.filter(want).sort((x, y) => y.says - x.says)[0];
  return best((c) => c.re.test(first)) || best((c) => c.says >= 8 && c.start.test(first)) || null;
}
/** A link to the code that wrote a line (the build's code map). */
function codeLink(l) {
  const hit = codeOf(l.text);
  return hit
    ? el(
        'button',
        {
          type: 'button',
          class: 'link mono',
          title: 'Where this line is written. Click to copy',
          onclick: (e) => copy(e.target, `${hit.file}:${hit.line}`),
        },
        `${hit.file}:${hit.line}`,
      )
    : null;
}

/** The text of an answer (dev/analysis/answers.js), read when its line is opened. */
function answerBox(app, l) {
  const { data: d = {} } = l,
    box = el('div', { class: 'answer' }, 'Reading…');
  const show = (text) => {
    if (text === undefined) {
      box.replaceChildren(
        el(
          'div',
          { class: 'muted' },
          d.answer ? 'Its text is no longer kept (the newest 300 are).' : 'Its text was not kept.',
        ),
      );
      return;
    }
    const name = `${String(d.kind || 'answer').replace(/\W+/g, '-')}-${l.vod || d.vodId || ''}-${l.q || l.t}.${text.startsWith('#EXTM3U') ? 'm3u8.txt' : 'txt'}`;
    box.replaceChildren(
      el(
        'div',
        { class: 'row-actions' },
        el('b', null, 'What Twitch answered'),
        link('Copy it', (e) => copy(e.target, text)),
        link('Save it as a file', () => download(name, text, 'text/plain')),
      ),
      el('pre', { class: 'answer-text' }, text),
    );
  };
  if (typeof d.text === 'string') show(d.text);
  else if (!d.answer) show(undefined);
  else
    app.d.answerTexts([d.answer]).then(
      (r) => show(r[d.answer]),
      (e) => {
        box.textContent = `Its text couldn't be read: ${e.message}`;
      },
    );
  return box;
}
/** A line's data without a kept answer's text. */
const withoutText = (l) => (l.stage === 'answer' && l.data ? Object.assign({}, l.data, { text: undefined }) : l.data);

/** Traces, one per row; the row clicked shows its data. */
export function traceList(app, label) {
  return longList({
    label,
    row: (l) =>
      el(
        'div',
        { class: `tr ${severity(l)}` },
        el('span', { class: 't' }, when(l.t)),
        stageName(l.stage || ''),
        el('span', { class: 'w' }, l.where),
        el(
          'span',
          { class: 'w' },
          [qualityName(l.q), typeof l.seg === 'number' ? `#${l.seg}` : ''].filter(Boolean).join(' '),
        ),
        el(
          'span',
          { class: 'x' },
          colored(l.text),
          l.since ? el('span', { class: 'muted' }, ` ×${l.times}, since ${when(l.since)}`) : null,
          l.asleep ? el('span', { class: 'muted' }, ` (the computer slept ${span(l.asleep)} of it)`) : null,
        ),
      ),
    detail: (l) =>
      [
        el('div', { class: 'detail-head' }, el('b', null, l.text)),
        el(
          'div',
          { class: 'muted' },
          [
            new Date(l.t).toLocaleString() + `.${String(l.t % 1000).padStart(3, '0')}`,
            l.tab && `tab ${l.tab}`,
            l.ver && `version ${l.ver}`,
            l.run && `run ${l.run}`,
            l.fault && 'made up by a failure switch',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        el(
          'div',
          { class: 'row-actions' },
          l.vod ? link('Open this VOD', () => app.openVod(l.vod)) : null,
          typeof l.seg === 'number' && l.vod
            ? link(`Everything about part ${l.seg}`, () => app.go('trace', { vod: l.vod, seg: l.seg }))
            : null,
          l.run ? link('Everything in this run', () => app.go('trace', { run: l.run })) : null,
          link('What was happening then?', () => app.go('moment', String(l.t))),
          codeLink(l),
          link('Copy', (e) => copy(e.target, JSON.stringify(l, null, 1))),
          noteOn(app, { kind: 'line', t: l.t, title: String(l.text).slice(0, 160), vod: l.vod }),
        ),
        el('pre', null, l.data === undefined ? '(no data)' : JSON.stringify(withoutText(l), null, 2)),
        l.stage === 'answer' ? answerBox(app, l) : null,
      ].filter(Boolean),
  });
}

// Log.
let logState = { words: '', level: 'debug', off: [] };
/** The Log tab. */
export function logTab(app) {
  const list = longList({
    label: 'Log lines',
    row: (l) =>
      el(
        'div',
        { class: `line ${l.level}` },
        el('span', { class: 't' }, when(l.t)),
        el('span', { class: 'l' }, l.level),
        el('span', { class: `from from-${l.where}` }, l.where),
        el('span', { class: 'x' }, l.text),
      ),
    detail: (l) => [
      el(
        'div',
        { class: 'muted' },
        [new Date(l.t).toLocaleString(), l.level, l.where, l.tab && `tab ${l.tab}`, l.ver && `version ${l.ver}`]
          .filter(Boolean)
          .join(' · '),
      ),
      el(
        'div',
        { class: 'row-actions' },
        link('What was happening then?', () => app.go('moment', String(l.t))),
        codeLink(l),
        noteOn(app, { kind: 'line', t: l.t, title: String(l.text).slice(0, 160), vod: l.vod }),
      ),
      el('pre', null, l.text),
    ],
  });
  const q = el('input', {
    id: 'q',
    type: 'search',
    placeholder: 'Words, all must match (e.g. berlu deleted)…',
    autocomplete: 'off',
    spellcheck: 'false',
    value: logState.words,
  });
  const level = select(
    { id: 'level', 'aria-label': 'Level' },
    [
      ['debug', 'Every level'],
      ['info', 'Info and up'],
      ['warn', 'Warnings and errors'],
    ],
    logState.level,
  );
  const SOURCES = ['background', 'page', 'player', 'auto-save', 'storage'];
  const src = SOURCES.map((s) => {
    const c = el('input', { type: 'checkbox', value: s });
    c.checked = !logState.off.includes(s);
    return c;
  });
  const count = el('span', { class: 'muted', id: 'logCount' });
  let shown = [];
  const match = (l) => {
    const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
    const off = src.filter((c) => !c.checked).map((c) => c.value);
    return (
      (LEVELS[l.level] ?? 1) >= LEVELS[level.value] &&
      !off.includes(l.where) &&
      words.every((w) => l.text.toLowerCase().includes(w))
    );
  };
  const draw = () => {
    logState = { words: q.value, level: level.value, off: src.filter((c) => !c.checked).map((c) => c.value) };
    shown = app.d.bg
      .filter((l) => l.level !== 'trace')
      .concat(app.d.lines)
      .filter(match)
      .sort((a, b) => b.t - a.t);
    count.textContent = `${num(shown.length)} line(s), newest first`;
    list.set(shown);
  };
  let timer = null;
  q.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(draw, 120);
  });
  [level, ...src].forEach((x) => x.addEventListener('change', draw));
  const box = el(
    'div',
    null,
    el(
      'div',
      { class: 'filters' },
      q,
      level,
      src.map((c) => el('label', null, c, ' ', el('span', { class: `from from-${c.value}` }, c.value))),
      el('span', { class: 'grow' }),
      count,
      el('button', { type: 'button', onclick: (e) => copy(e.target, asText(shown.slice().reverse())) }, 'Copy shown'),
    ),
    list.el,
  );
  draw();
  return {
    el: box,
    refresh: draw,
    add: (lines) => {
      const n = lines.filter((l) => l.level !== 'trace' && match(l)).reverse();
      shown = n.concat(shown);
      count.textContent = `${num(shown.length)} line(s), newest first`;
      list.prepend(n);
    },
  };
}

// Trace.
const EMPTY = {
  vod: '',
  seg: '',
  words: '',
  status: '',
  kind: '',
  q: '',
  minMs: '',
  run: '',
  problems: false,
  stages: null,
  limit: 5000,
  since: 0,
  until: 0,
};
let traceState = Object.assign({}, EMPTY);
/** Searches kept by name (storage.local devFilters); the address has them too. */
function savedSearches(app, read) {
  const box = el('div', { class: 'filters', id: 'savedSearches' });
  const write = async (change) => {
    const { devFilters } = await api.storage.local.get({ devFilters: {} });
    change(devFilters);
    await api.storage.local.set({ devFilters });
    app.filters = devFilters;
    draw();
  };
  const draw = () => {
    const name = el('input', { type: 'text', placeholder: 'Name this search', 'aria-label': 'Name this search' });
    const keep = () => {
      const n = name.value.trim();
      if (!n) {
        name.focus();
        return;
      }
      read();
      write((all) => {
        all[n] = Object.fromEntries(
          Object.entries(traceState).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(EMPTY[k])),
        );
      });
    };
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') keep();
    });
    box.replaceChildren(
      ...Object.entries(app.filters || {}).map(([n, f]) =>
        el(
          'span',
          { class: 'chip' },
          link(n, () => app.go('trace', f)),
          ' ',
          el(
            'button',
            {
              type: 'button',
              class: 'link',
              'aria-label': `Forget ${n}`,
              onclick: () =>
                write((all) => {
                  delete all[n];
                }),
            },
            '×',
          ),
        ),
      ),
      name,
      link('Keep it', keep),
      link('Copy its address', (e) => {
        read();
        copy(
          e.target,
          `${location.href.split('#')[0]}#trace=${encodeURIComponent(JSON.stringify(Object.fromEntries(Object.entries(traceState).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(EMPTY[k])))))}`,
        );
      }),
    );
  };
  draw();
  return box;
}

/** The Trace tab, with filters (`asked`: set by another tab). */
export function traceTab(app, asked) {
  if (asked) traceState = Object.assign({}, EMPTY, asked);
  const s = traceState;
  const vods = app.vods.filter((v) => v.key);
  const input = (id, attrs) =>
    el(
      'input',
      Object.assign({ id, autocomplete: 'off', spellcheck: 'false', value: s[attrs.key] ?? '' }, attrs, { key: null }),
    );
  const vod = select(
    { id: 'tvod', 'aria-label': 'VOD' },
    [['', 'Every VOD'], ...vods.map((v) => [v.key, vodName(v).slice(0, 90)])],
    s.vod,
  );
  if (s.vod && vod.value !== s.vod) {
    vod.append(el('option', { value: s.vod }, s.vod));
    vod.value = s.vod;
  }
  const seg = input('tseg', {
    key: 'seg',
    type: 'number',
    min: '0',
    placeholder: 'Part no.',
    'aria-label': 'Part number',
  });
  const words = input('tq', { key: 'words', type: 'search', placeholder: 'Words in the text or data…' });
  const status = select(
    { id: 'tstatus', 'aria-label': 'Answer' },
    [
      ['', 'Any answer'],
      ['bad', 'Failed (429, 5xx, network)'],
      ['200', '200 found'],
      ['403', '403 deleted'],
      ['404', '404 deleted'],
      ['429', '429 too many'],
      ['503', '503 busy'],
      ['error', 'Network error'],
    ],
    s.status,
  );
  const kind = select(
    { id: 'tkind', 'aria-label': 'Kind of request' },
    [['', 'Any request'], ...KINDS.map((k) => [k, k])],
    s.kind,
  );
  const quality = select(
    { id: 'tquality', 'aria-label': 'Quality' },
    [
      ['', 'Any quality'],
      ...['chunked', '1080p60', '720p60', '480p30', '360p30', '160p30', 'audio_only'].map((x) => [x, qualityName(x)]),
    ],
    s.q,
  );
  const slow = input('tslow', {
    key: 'minMs',
    type: 'number',
    min: '0',
    step: '100',
    placeholder: 'Slower than, ms',
    'aria-label': 'Slower than, in ms',
  });
  const run = input('trun', { key: 'run', type: 'search', placeholder: 'Run id', 'aria-label': 'Auto-save run' });
  const bad = el('input', { type: 'checkbox', id: 'tbad' });
  bad.checked = !!s.problems;
  const limit = select(
    { id: 'tlimit', 'aria-label': 'How many' },
    [
      ['1000', 'Newest 1,000'],
      ['5000', 'Newest 5,000'],
      ['20000', 'Newest 20,000'],
    ],
    String(s.limit),
  );
  const stages = Object.keys(STAGES).map((k) => {
    const c = el('input', { type: 'checkbox', class: 'stage', value: k });
    c.checked = !s.stages || s.stages.includes(k);
    return c;
  });
  const count = el('span', { class: 'muted', id: 'tcount' });
  const list = traceList(app, 'Traces');
  let turn = 0,
    rows = [];
  const range =
    s.since || s.until
      ? el(
          'span',
          { class: 'chip on', id: 'trange' },
          `${s.since ? when(s.since) : ''} to ${s.until ? when(s.until) : 'now'} `,
          link('any time', () => {
            s.since = s.until = 0;
            range.remove();
            load();
          }),
        )
      : null;
  const filter = () => {
    const on = stages.filter((c) => c.checked).map((c) => c.value);
    traceState = {
      vod: vod.value,
      seg: seg.value,
      words: words.value.trim(),
      status: status.value,
      kind: kind.value,
      q: quality.value,
      minMs: slow.value,
      run: run.value.trim(),
      problems: bad.checked,
      stages: on.length === stages.length ? null : on,
      limit: Number(limit.value),
      since: s.since,
      until: s.until,
    };
    const t = traceState;
    return {
      [!t.vod || app.vodByKey.has(t.vod) ? 'vodExact' : 'vod']: t.vod,
      since: t.since,
      until: t.until,
      seg: t.seg === '' ? null : Number(t.seg),
      words: t.words,
      status: t.status,
      kind: t.kind,
      q: t.q,
      minMs: Number(t.minMs) || 0,
      run: t.run,
      problems: t.problems,
      stages: t.stages || undefined,
      limit: t.limit,
    };
  };
  /** - an older search can come back later */
  const load = async () => {
    const mine = ++turn,
      f = filter(),
      t0 = performance.now();
    count.textContent = 'Searching…';
    const r = traceState.stages && !traceState.stages.length ? { lines: [] } : await app.d.query(f);
    if (mine !== turn) return;
    rows = r.lines;
    count.textContent =
      `${num(rows.length)} row(s), newest first, ${Math.round(performance.now() - t0)} ms` +
      (r.more ? ' (there are older ones: narrow the filters)' : '') +
      (r.error ? ` · ${r.error}` : '');
    list.set(rows);
  };
  let timer = null;
  [seg, words, slow, run].forEach((x) =>
    x.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(load, 200);
    }),
  );
  [vod, status, kind, quality, limit, bad, ...stages].forEach((x) => x.addEventListener('change', load));
  const all = (on) => {
    stages.forEach((c) => {
      c.checked = on;
    });
    load();
  };
  const box = el(
    'div',
    null,
    el(
      'div',
      { class: 'filters' },
      vod,
      seg,
      words,
      status,
      kind,
      quality,
      slow,
      run,
      el('label', null, bad, ' Only real problems'),
      limit,
      range,
      el(
        'button',
        {
          type: 'button',
          onclick: () => {
            traceState = Object.assign({}, EMPTY);
            app.show('trace');
          },
        },
        'Reset',
      ),
    ),
    el(
      'div',
      { class: 'filters stages' },
      stages.map((c) => el('label', { title: STAGES[c.value] }, c, ' ', stageName(c.value))),
      link('all', () => all(true)),
      link('none', () => all(false)),
    ),
    savedSearches(app, filter),
    el(
      'div',
      { class: 'filters' },
      count,
      el('span', { class: 'grow' }),
      el('button', { type: 'button', onclick: (e) => copy(e.target, JSON.stringify(rows, null, 1)) }, 'Copy as JSON'),
      el('button', { type: 'button', onclick: (e) => copy(e.target, asText(rows.slice().reverse())) }, 'Copy as text'),
    ),
    list.el,
  );
  load();
  return {
    el: box,
    refresh: load,
    add: async (lines, matcher) => {
      const n = lines.filter((l) => l.level === 'trace' && matcher(filter())(l)).reverse();
      rows = n.concat(rows);
      if (n.length) list.prepend(n);
    },
  };
}
