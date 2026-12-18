// Dev page: the SSAI tab. Twitch's VOD SSAI (vod_ssai_options tokens and the
// elastic-weaver /v1/vod/ playlists that hide -muted file names), and how the
// extension got around it: per VOD, per event, down to what Twitch sent.
import { ssaiBad } from '../../../dev/analysis/signals.js';
import {
  BUCKETS,
  bucketOf,
  byVod,
  countBy,
  explain,
  median,
  outcomeOf,
  pctl,
  sessionKeys,
} from '../../../dev/analysis/ssai.js';
import {
  badge,
  bars,
  card,
  copy,
  el,
  fold,
  link,
  muted,
  num,
  plural,
  span,
  table,
  when,
  longList,
} from '../kit/dev-ui.js';

/** a / b as a percentage, or "—". */
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');
/** A bitrate in kb/s or Mb/s. */
const kbpsLabel = (kbps) => (kbps ? (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mb/s` : `${kbps} kb/s`) : '?');
/** A duration, or "—". */
const msOr = (n) => (typeof n === 'number' ? span(n) : '—');

const OUTCOME = {
  switched: ['Bypassed', 'good', 'The extension swapped SSAI for the direct VOD playlist'],
  clean: ['No SSAI', '', 'Twitch sent the direct playlist: nothing to do'],
  cancelled: ['Called off', '', 'The player cancelled its own request (it left the VOD): not a failure'],
  fallback: ['Failed', 'bad', 'The bypass failed: the player kept SSAI, muted parts stay muted'],
  unbypassed: ['Unbypassed', 'bad', 'An SSAI media playlist reached the player'],
};
const KIND = { gql: 'GQL token', master: 'Master', media: 'Media' };
const STATE = {
  ok: ['Bypassed', 'good'],
  clean: ['No SSAI', ''],
  bad: ['SSAI kept', 'bad'],
  cancelled: ['Called off', ''],
};
/** A badge for how an SSAI bypass ended. */
const outBadge = (x) => {
  const [t, tone, tip] = OUTCOME[outcomeOf(x)] || [x.outcome, ''];
  const b = badge(t, tone);
  if (tip) b.dataset.tip = tip;
  return b;
};

/** A codec string's name. */
function codecName(c) {
  if (!c) return '';
  return c
    .split(',')
    .map((p) =>
      /^(hev1|hvc1)/.test(p)
        ? 'HEVC'
        : /^av01/.test(p)
          ? 'AV1'
          : /^avc1/.test(p)
            ? 'H.264'
            : /^mp4a/.test(p)
              ? 'AAC'
              : p,
    )
    .join(' + ');
}

/** One row per event in the list. */
function rowSummary(x) {
  if (x.kind === 'master') {
    const lad = x.variants != null ? `${x.variants}→${x.directVariants ?? '?'} q` : null;
    const t =
      x.gqlMs != null ? `gql ${Math.round(x.gqlMs)} · usher ${x.usherMs != null ? Math.round(x.usherMs) : '–'}` : null;
    return [
      x.cluster || 'weaver',
      lad,
      x.directHost ? x.directHost.split('.')[0] : null,
      x.step && outcomeOf(x) !== 'switched' ? `at ${x.step}` : null,
      t,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (x.kind === 'gql') {
    if (x.outcome === 'clean') return `direct · ${x.platform || '?'}${x.maxRes ? ' · ' + x.maxRes : ''}`;
    return [
      x.type || 'SSAI',
      x.midrolls ? 'midrolls' : null,
      x.platform && x.retryPlatform ? `${x.platform}→${x.retryPlatform}` : x.platform,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (x.kind === 'media')
    return [
      x.host,
      x.files != null ? `${x.files} files` : null,
      x.media && x.media.discontinuities ? `${x.media.discontinuities} discontinuities` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  return '';
}

/** Where the time went: GQL token, usher, reading the answer. */
function waterfall(x) {
  const parts = [
    ['gql', 'GQL token', x.gqlMs],
    ['usher', 'usher', x.usherMs],
    ['read', 'read', x.readMs],
  ].filter(([, , v]) => typeof v === 'number' && v >= 0);
  const total = x.ms || parts.reduce((a, [, , v]) => a + v, 0);
  if (!parts.length || !total) return null;
  return el(
    'div',
    { class: 'ssai-sec' },
    el('h4', null, 'Time to bypass ', el('span', { class: 'muted' }, span(total))),
    el(
      'div',
      { class: 'ssai-wf' },
      parts.map(([k, label, v]) =>
        el('i', {
          class: `wf-${k}`,
          style: `width:${Math.max(2, (100 * v) / total)}%`,
          'data-tip': `${label}: ${span(v)}`,
        }),
      ),
    ),
    el(
      'div',
      { class: 'legend' },
      parts.map(([k, label, v]) => el('span', null, el('i', { class: `sw wf-${k}` }), `${label} ${span(v)}`)),
    ),
  );
}

/** The weaver's qualities next to the direct playlist's. */
function ladderTable(x) {
  const w = x.weaverList || [],
    d = x.directList || [];
  if (!w.length && !d.length) return null;
  const ids = [...new Set([...w.map((v) => v.id), ...d.map((v) => v.id)])];
  const cell = (v) =>
    v
      ? [v.res || '?', v.fps ? `@${v.fps}` : '', ' · ', kbpsLabel(v.kbps), v.source ? ` · ${v.source}` : ''].join('')
      : '—';
  return el(
    'div',
    { class: 'ssai-sec' },
    el('h4', null, 'Qualities: SSAI weaver → direct'),
    table(
      [
        ['Quality', (id) => id],
        ['Weaver', (id) => cell(w.find((v) => v.id === id))],
        ['Direct', (id) => cell(d.find((v) => v.id === id))],
        ['Codec', (id) => codecName((d.find((v) => v.id === id) || w.find((v) => v.id === id) || {}).codecs)],
        [
          '',
          (id) => {
            const a = w.find((v) => v.id === id),
              b = d.find((v) => v.id === id);
            if (a && !b) return x.outcome === 'switched' ? badge('lost', 'warn') : '';
            if (!a && b) return badge('gained', '');
            if (a && b && a.kbps && b.kbps && Math.abs(a.kbps - b.kbps) / a.kbps > 0.05)
              return badge('bitrate differs', 'warn');
            return a && b ? badge('same', 'good') : '';
          },
        ],
      ],
      ids,
    ),
    w[0] || d[0]
      ? el(
          'div',
          { class: 'muted small' },
          'Served from: ',
          [
            w[0] && `weaver ${w[0].host || '?'}${w[0].path ? ' ' + w[0].path : ''}`,
            d[0] && `direct ${d[0].host || '?'}${d[0].path ? ' ' + d[0].path : ''}`,
          ]
            .filter(Boolean)
            .join(' → '),
        )
      : null,
  );
}

/** A master playlist's session data, as a table. */
function sessionTable(x) {
  const keys = [...new Set([...Object.keys(x.session || {}), ...Object.keys(x.directSession || {})])].sort();
  if (!keys.length) return null;
  return el(
    'div',
    { class: 'ssai-sec' },
    el('h4', null, 'Session data (#EXT-X-SESSION-DATA)'),
    table(
      [
        ['Key', (k) => el('code', null, k)],
        ['Weaver', (k) => (x.session || {})[k] ?? '—'],
        ['Direct', (k) => (x.directSession || {})[k] ?? '—'],
      ],
      keys,
    ),
  );
}

/** What a playback token said, as a table. */
function tokenTable(x) {
  const a = x.reqToken || (x.usher && x.usher.token),
    b = x.newToken;
  if (!a && !b) return null;
  const rows = [
    ['platform', (t) => t.platform],
    ['SSAI', (t) => (t.ssai ? `on${t.ssaiType ? ' · ' + t.ssaiType : ''}` : 'off')],
    ['max resolution', (t) => t.maxRes],
    ['max bitrate', (t) => (t.maxBitrate ? kbpsLabel(t.maxBitrate) : null)],
    ['logged in', (t) => (t.loggedIn ? 'yes' : 'no')],
    ['device id', (t) => (t.hasDeviceId ? 'yes' : 'no')],
    ['privileged', (t) => (t.privileged ? 'yes' : 'no')],
    ['expires in', (t) => (t.expiresIn != null ? `${Math.round(t.expiresIn / 60)} min` : null)],
    ['version', (t) => t.version],
    ['resolution cap reasons', (t) => t.capReasons],
    ['SSAI options', (t) => t.ssaiOptions],
    ['fields', (t) => t.keys],
  ];
  const v = (t, f) => (t ? (f(t) ?? '—') : '—');
  return el(
    'div',
    { class: 'ssai-sec' },
    el('h4', null, "Access token: the player's → the extension's"),
    table(
      [
        ['', ([k]) => k],
        ["Player's (why SSAI)", ([k, f]) => el('span', { class: 'mono' }, String(v(a, f)))],
        [
          'After bypass',
          ([k, f]) => {
            const s = String(v(b, f));
            return el('span', { class: a && b && String(v(a, f)) !== s ? 'mono diff' : 'mono' }, s);
          },
        ],
      ],
      rows,
    ),
  );
}

/** The usher request's options, as a table. */
function usherTable(x) {
  const u = x.usher;
  if (!u || !u.params) return null;
  const keys = Object.keys(u.params).sort();
  return el(
    'div',
    { class: 'ssai-sec' },
    el('h4', null, 'Usher request ', el('code', null, u.path || '')),
    keys.length
      ? el(
          'div',
          { class: 'ssai-params' },
          keys.map((k) => el('span', null, el('code', null, k), '=', el('span', { class: 'mono' }, u.params[k]))),
        )
      : muted('No query parameters.'),
  );
}

/** A media playlist's shape, as a table. */
function mediaTable(x) {
  if (!x.media && x.kind !== 'media') return null;
  const m = x.media || {};
  return el(
    'div',
    { class: 'ssai-sec' },
    el('h4', null, 'SSAI media playlist'),
    el(
      'div',
      { class: 'ssai-kv' },
      [
        ['Playlist host', x.host],
        ['File host', x.segmentHost],
        ['Files', x.files],
        ['Total duration', x.totalDuration != null ? `${x.totalDuration} s` : null],
        ['Content offset', x.contentOffset != null ? `${x.contentOffset} s` : null],
        ['Media sequence', x.mediaSeq],
        ['ENDLIST', x.hasEndlist == null ? null : x.hasEndlist ? 'yes' : 'no (sliding window)'],
        ['?dna= files', x.hasDna == null ? null : x.hasDna ? 'yes' : 'no'],
        ['Target duration', m.targetDuration],
        ['Discontinuities', m.discontinuities],
        ['Date ranges', m.dateRanges],
        ['Ad markers', m.adMarkers],
        ['HLS version', m.version],
        ['fMP4 (EXT-X-MAP)', m.map == null ? null : m.map ? 'yes' : 'no'],
        ['IVS tags', m.ivsTags && m.ivsTags.join(' ')],
      ]
        .filter(([, v]) => v != null && v !== '')
        .map(([k, v]) =>
          el('div', { class: 'ssai-cell' }, el('div', { class: 'muted' }, k), el('div', { class: 'mono' }, String(v))),
        ),
    ),
  );
}

/** An SSAI bypass's details. */
function details(app, x, open) {
  const fields = [
    ['Where', `${x.where || '?'}${x.tab ? ' · tab ' + x.tab : ''}`],
    ['Version', x.version],
    ['HTTP', x.status],
    ['Failed at', x.step && outcomeOf(x) !== 'switched' ? x.step : null],
    ['GQL operation', x.opName],
    [
      'Token asked',
      x.tokenAs
        ? `${x.tokenAs === 'login' ? 'with your login' : 'anonymously'}${x.loginTokenDropped ? ` (login one dropped: ${x.loginTokenDropped})` : ''}`
        : null,
    ],
    ['Weaver node', [x.node, x.nodeType].filter(Boolean).join(' · ') || null],
    ['Direct CDN', x.directHost],
    ['Headers dropped', x.headersStripped && x.headersStripped.length ? x.headersStripped.join(', ') : null],
    ['Auth kept', x.authPreserved == null ? null : x.authPreserved ? 'yes' : 'no'],
    [
      'SSAI ad options',
      x.type
        ? [
            x.type,
            x.midrolls ? 'midrolls' : 'no midrolls',
            x.adBreakDuration ? `break ${x.adBreakDuration}s` : null,
            x.midrollInterval ? `every ${x.midrollInterval}s` : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : null,
    ],
    ['Error', x.error],
  ].filter(([, v]) => v != null && v !== '');
  return [
    el(
      'div',
      { class: 'detail-head' },
      outBadge(x),
      el(
        'b',
        null,
        `${KIND[x.kind] || x.kind}${x.channel ? ' · ' + x.channel : ''}${x.vodId ? ' · VOD ' + x.vodId : ''}`,
      ),
    ),
    el('div', { class: 'muted', style: 'margin:4px 0 8px' }, new Date(x.t).toLocaleString()),
    el('p', { class: 'ssai-explain' }, explain(x)),
    el(
      'div',
      { class: 'row-actions', style: 'margin-bottom:10px' },
      link('Trace around this event', () =>
        app.go('trace', { stages: ['ssai', 'playlist'], since: x.t - 5000, until: x.t + 10000 }),
      ),
      ' · ',
      link('Copy JSON', (e) => copy(e.target, JSON.stringify(x, null, 2))),
    ),
    waterfall(x),
    fields.length
      ? el(
          'div',
          { class: 'ssai-kv' },
          fields.map(([k, v]) =>
            el(
              'div',
              { class: 'ssai-cell' },
              el('div', { class: 'muted' }, k),
              el('div', { class: 'mono' }, String(v)),
            ),
          ),
        )
      : null,
    ladderTable(x),
    tokenTable(x),
    usherTable(x),
    sessionTable(x),
    mediaTable(x),
    !x.weaverList && x.codecs && x.codecs.length
      ? el('div', { class: 'ssai-sec' }, el('h4', null, 'Codecs'), el('pre', null, x.codecs.join('\n')))
      : null,
    x.kind === 'master' && !x.weaverList
      ? muted(
          'Recorded by an older version: qualities, session data, token and timing details are only kept from this version on.',
        )
      : null,
    fold(open, 'ssai-raw', 'Raw record', el('pre', null, JSON.stringify(x, null, 2))),
  ].filter(Boolean);
}

const FILTERS = [
  ['all', 'All'],
  ['problems', 'Problems'],
  ['switched', 'Bypassed'],
  ['cancelled', 'Called off'],
  ['clean', 'No SSAI'],
];
/** Whether an SSAI line passes the filter `f`. */
const keep = (f, x) => f === 'all' || (f === 'problems' ? ssaiBad(x) : outcomeOf(x) === f);

/** An SSAI line's key. */
const keyOf = (x) => `${x.t}|${x.kind}|${x.outcome}|${x.vodId}|${x.tab}`;

/** - Made once: redrawing the tab keeps the event shown and where the list is. */
export function ssaiTab(app) {
  const box = el('div');
  const open = new Set();
  let filter = 'all',
    vodFilter = null,
    drawn = null,
    drawnFor = null;
  const listView = longList({
    label: 'SSAI events',
    row: (x) => {
      const [t, tone] = OUTCOME[outcomeOf(x)] || [x.outcome, ''];
      return el(
        'div',
        { class: `ssai-row ${ssaiBad(x) ? 'bad' : ''}` },
        el('span', { class: 't' }, when(x.t)),
        el('span', { class: 's st-ssai' }, KIND[x.kind] || x.kind),
        el('span', { class: tone ? `ssai-out ${tone}` : 'ssai-out' }, t),
        el('span', { class: 'w' }, [x.channel, x.vodId].filter(Boolean).join(' ') || '—'),
        el('span', { class: 'x' }, rowSummary(x)),
        el('span', { class: 't', style: 'text-align:right' }, typeof x.ms === 'number' ? span(x.ms) : ''),
      );
    },
    detail: (x) => details(app, x, open),
  });
  const head = el('div'),
    empty = muted('No event matches.'),
    tail = el('div');
  /**
   * Draws the tab. The live view redraws on every new line: nothing to do
   * unless an SSAI event came, or the filters changed. In order: the verdict;
   * per VOD; where the time goes, and where Twitch served it from; what Twitch
   * sends, over every event (spots a change in its setup); the events. The list
   * is put in place once: moving it out and back would lose its scroll.
   */
  const draw = () => {
    const all = app.d.stats
      .flatMap((s) => s.ssai || [])
      .slice()
      .sort((a, b) => b.t - a.t);
    const now = `${app.d.stats.length}|${all.length}|${all.length ? keyOf(all[0]) : ''}|${filter}|${vodFilter}`;
    if (now === drawn && app.d === drawnFor) return;
    drawn = now;
    drawnFor = app.d;
    if (!all.length) {
      box.replaceChildren(
        el('h2', null, 'Twitch VOD SSAI'),
        muted('No VOD access token or SSAI playlist recorded yet. Open any Twitch VOD to record it.'),
        el(
          'p',
          null,
          link('Open the Trace tab (stage: ssai)', () => app.go('trace', { stages: ['ssai'] })),
        ),
      );
      return;
    }
    const names = new Map((app.d.vods || []).filter((v) => v.vodId).map((v) => [String(v.vodId), v.channel]));
    for (const x of all)
      if (!x.channel && x.vodId && names.get(String(x.vodId))) x.channel = names.get(String(x.vodId));
    const vods = byVod(all);
    const badVods = vods.filter((v) => v.state === 'bad');
    const ssaiVods = vods.filter((v) => v.state !== 'clean');
    const switched = all.filter((x) => x.outcome === 'switched');
    const cancelled = all.filter((x) => outcomeOf(x) === 'cancelled');
    const bad = all.filter(ssaiBad);
    const lost = [...new Set(switched.flatMap((x) => x.lost || []))];
    const fewer = switched.filter(
      (x) => x.variants != null && x.directVariants != null && x.directVariants < x.variants,
    );
    const gqlN = switched.filter((x) => x.kind === 'gql').length,
      masterN = switched.filter((x) => x.kind === 'master').length;
    const total = switched.map((x) => x.ms);

    const banner = badVods.length
      ? el(
          'div',
          { class: 'ssai-banner bad' },
          el('b', null, `${plural(badVods.length, 'VOD')} kept Twitch's SSAI playlist`),
          ': muted parts there were not unmuted. ',
          badVods.slice(0, 4).map((v, i) => [
            i ? ', ' : '',
            link(`${v.channel || ''} ${v.vodId || ''}`.trim(), () => {
              vodFilter = v.vodId;
              filter = 'all';
              draw();
            }),
          ]),
        )
      : el(
          'div',
          { class: 'ssai-banner good' },
          el(
            'b',
            null,
            ssaiVods.length
              ? `Every SSAI VOD was bypassed (${plural(ssaiVods.length, 'VOD')})`
              : 'No VOD came with SSAI',
          ),
          cancelled.length
            ? `. ${plural(cancelled.length, 'request')} called off by the player when it left a VOD: not failures.`
            : '.',
        );

    const cards = el(
      'section',
      { class: 'cards' },
      card(
        'VODs with SSAI',
        `${num(ssaiVods.length)} / ${num(vods.length)}`,
        `${pct(ssaiVods.length, vods.length)} of the VODs opened`,
      ),
      card(
        'Bypassed',
        `${num(switched.length)} / ${num(switched.length + bad.length)}`,
        bad.length ? `${plural(bad.length, 'failure')}` : 'no failure',
        bad.length ? 'bad' : switched.length ? 'good' : '',
      ),
      card('Called off by the player', num(cancelled.length), 'left the VOD before the bypass ended'),
      card(
        'Time to bypass',
        msOr(median(total)),
        `median · p90 ${msOr(pctl(total, 90))} · max ${msOr(pctl(total, 100))}`,
      ),
      card(
        'GQL / usher',
        `${msOr(median(switched.map((x) => x.gqlMs)))} / ${msOr(median(switched.map((x) => x.usherMs)))}`,
        'median of each step',
      ),
      card(
        'Qualities kept',
        lost.length || fewer.length ? `${plural(fewer.length || lost.length, 'bypass', 'bypasses')} lost some` : 'All',
        lost.length
          ? `lost: ${lost.join(', ')}`
          : fewer.length
            ? `e.g. ${fewer[0].variants} → ${fewer[0].directVariants} (${fewer[0].channel || fewer[0].vodId})`
            : `via ${masterN ? 'master fallback' : ''}${masterN && gqlN ? ' + ' : ''}${gqlN ? 'GQL token swap' : ''}`,
        lost.length || fewer.length ? 'warn' : 'good',
      ),
    );

    const vodTable = table(
      [
        ['', (v) => badge(...STATE[v.state])],
        ['Channel', (v) => v.channel || '—'],
        ['VOD', (v) => el('span', { class: 'mono' }, v.vodId || '—')],
        ['Last', (v) => when(v.last)],
        [
          'Events',
          (v) =>
            el(
              'span',
              { class: 'ssai-counts' },
              Object.entries(v.counts).map(([o, n]) => {
                const [t, tone] = OUTCOME[o] || [o, ''];
                return badge(`${t} ${n}`, tone);
              }),
            ),
        ],
        ['Weaver', (v) => [...v.clusters].join(', ') || '—'],
        ['Direct CDN', (v) => [...v.cdns].map((h) => h.split('.')[0]).join(', ') || '—'],
        [
          'Qualities',
          (v) => {
            const t = v.ladder
              ? `${v.weaverLadder ? v.weaverLadder.length : '?'} → ${v.ladder.length}${v.lost.length ? ` (lost ${v.lost.join(', ')})` : ''}`
              : v.counted
                ? `${v.counted.variants} → ${v.counted.directVariants}`
                : '—';
            return v.lost.length || v.fewer ? el('b', { class: 'warn' }, t) : t;
          },
        ],
        ['Bypass', (v) => msOr(v.ms), 'num'],
      ],
      vods.slice(0, 40),
      {
        onrow: (v) => {
          vodFilter = vodFilter === v.vodId ? null : v.vodId;
          draw();
        },
      },
    );

    const bucketRows = BUCKETS.map(([, , label]) => ({
      label,
      value: total.filter((n) => typeof n === 'number' && bucketOf(n) === label).length,
    })).map((r) => Object.assign(r, { text: num(r.value) }));
    const cols = el(
      'div',
      { class: 'cols' },
      el(
        'section',
        null,
        el('h3', null, 'Time to bypass'),
        bucketRows.some((r) => r.value) ? bars(bucketRows) : muted('No bypass yet.'),
      ),
      el(
        'section',
        null,
        el('h3', null, 'Weaver clusters'),
        bars(
          countBy(
            all.filter((x) => x.cluster),
            (x) => x.cluster,
          ).map(([label, value]) => ({ label, value, text: num(value) })),
        ),
      ),
      el(
        'section',
        null,
        el('h3', null, 'Direct CDN hosts'),
        (() => {
          const r = countBy(switched, (x) => x.directHost);
          return r.length ? bars(r.map(([label, value]) => ({ label, value, text: num(value) }))) : muted('None yet.');
        })(),
      ),
      el(
        'section',
        null,
        el('h3', null, 'Events by path and outcome'),
        bars(
          countBy(all, (x) => `${KIND[x.kind] || x.kind} · ${(OUTCOME[outcomeOf(x)] || [x.outcome])[0]}`).map(
            ([label, value]) => ({ label, value, text: num(value) }),
          ),
        ),
      ),
    );

    const keys = sessionKeys(all);
    const tokens = all.map((x) => x.reqToken || (x.usher && x.usher.token)).filter(Boolean);
    const vals = (m) =>
      [...m.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([v, n]) => `${v}${m.size > 1 ? ` ×${n}` : ''}`)
        .join(', ') || '—';
    const twitch = el(
      'div',
      null,
      keys.length
        ? table(
            [
              ['Session data key', (k) => el('code', null, k.key)],
              ['Weaver values', (k) => vals(k.weaver)],
              ['Direct values', (k) => vals(k.direct)],
              ['First seen', (k) => when(k.first)],
            ],
            keys,
          )
        : muted('No session data recorded yet (older version, or no master playlist).'),
      tokens.length
        ? el(
            'div',
            { class: 'cols' },
            el(
              'section',
              null,
              el('h3', null, "Player's token: platform"),
              bars(
                countBy(tokens, (t) => t.platform || '?').map(([label, value]) => ({ label, value, text: num(value) })),
              ),
            ),
            el(
              'section',
              null,
              el('h3', null, "Player's token: SSAI options"),
              bars(
                countBy(tokens, (t) => (t.ssai ? t.ssaiOptions || t.ssaiType || 'on' : 'off')).map(
                  ([label, value]) => ({ label, value, text: num(value) }),
                ),
              ),
            ),
          )
        : null,
      (() => {
        const ladders = countBy(
          all.filter((x) => x.weaverList),
          (x) =>
            x.weaverList.map((v) => v.id).join(' ') +
            '  →  ' +
            (x.directList ? x.directList.map((v) => v.id).join(' ') : '—'),
        );
        return ladders.length
          ? el(
              'section',
              null,
              el('h3', null, 'Quality ladders (weaver → direct)'),
              table(
                [
                  ['Ladder', ([l]) => el('span', { class: 'mono' }, l)],
                  ['Times', ([, n]) => num(n), 'num'],
                ],
                ladders,
              ),
            )
          : null;
      })(),
    );

    const list = all.filter((x) => keep(filter, x) && (!vodFilter || x.vodId === vodFilter));
    listView.keep(list, keyOf);
    const chips = el(
      'div',
      { class: 'chips' },
      FILTERS.map(([k, label]) => {
        const n = all.filter((x) => keep(k, x) && (!vodFilter || x.vodId === vodFilter)).length;
        return el(
          'button',
          {
            type: 'button',
            class: `chip${filter === k ? ' on' : ''}`,
            disabled: !n && k !== 'all' ? '' : null,
            onclick: () => {
              filter = k;
              draw();
            },
          },
          `${label} ${num(n)}`,
        );
      }),
      vodFilter
        ? el(
            'button',
            {
              type: 'button',
              class: 'chip on',
              onclick: () => {
                vodFilter = null;
                draw();
              },
              title: 'Show every VOD',
            },
            `VOD ${vodFilter} ✕`,
          )
        : null,
    );

    head.replaceChildren(
      banner,
      cards,
      el(
        'p',
        { class: 'muted' },
        "Twitch's VOD SSAI hides the ",
        el('code', null, '-muted'),
        ' file names behind ',
        el('code', null, '/v1/vod/'),
        ' playlists, so muted parts can only be found once the player has the direct playlist back. ',
        link('Raw SSAI traces', () => app.go('trace', { stages: ['ssai'] })),
      ),
      el('h2', null, `VODs (${num(vods.length)})`),
      muted('Click a VOD to show only its events below.'),
      vodTable,
      el('h2', null, `Events (${num(list.length)})`),
      chips,
    );
    listView.el.hidden = !list.length;
    empty.hidden = !!list.length;
    tail.replaceChildren(
      cols,
      fold(open, 'ssai-twitch', 'What Twitch sent (session data, tokens, quality ladders)', twitch),
    );
    if (box.firstChild !== head) box.replaceChildren(head, listView.el, empty, tail);
  };
  draw();
  return { el: box, refresh: draw, live: true };
}
