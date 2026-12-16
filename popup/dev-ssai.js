// Dev page: the SSAI tab — technical monitoring of Twitch's VOD SSAI rollout
// (vod_ssai_options / elastic-weaver /v1/vod/ playlists) and bypass health.
import { badge, bars, card, copy, el, link, longList, muted, num, plural, span, table, when } from './dev-ui.js';

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');
const median = (arr) => {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const bitrateLabel = (kbps) => (kbps ? `${(kbps / 1000).toFixed(1)}M` : '?');

const OUTCOME_BADGE = {
  switched: ['Bypassed', 'good'],
  clean: ['Direct', ''],
  fallback: ['Failed', 'bad'],
  unbypassed: ['Unbypassed', 'bad'],
};

const KIND_LABEL = {
  gql: 'GQL',
  master: 'Master',
  media: 'Media',
};

function shortCodecs(codecs) {
  if (!codecs || !codecs.length) return '';
  const names = new Set();
  for (const c of codecs) {
    if (/hev1|hvc1/i.test(c)) names.add('HEVC');
    if (/av01/i.test(c)) names.add('AV1');
    if (/avc1/i.test(c)) names.add('H.264');
  }
  return [...names].join(', ');
}

function groupKey(x) {
  if (x.kind === 'gql') return [x.type || 'SSAI', x.midrolls ? 'midrolls' : 'no midrolls', x.adBreakDuration && x.midrollInterval ? `${x.adBreakDuration}s/${x.midrollInterval}s` : null].filter(Boolean).join(' · ');
  if (x.kind === 'master') return [x.cluster || x.node || 'weaver', x.nodeType].filter(Boolean).join(' · ');
  if (x.kind === 'media') return x.host || '/v1/vod/';
  return 'unknown';
}

function rowSummary(x) {
  if (x.kind === 'gql') {
    if (x.outcome === 'clean') return `direct (${x.platform || '?'}${x.maxRes ? ', ' + x.maxRes : ''})`;
    const q = x.maxRes ? (x.retryMaxRes && x.retryMaxRes !== x.maxRes ? `${x.maxRes} → ${x.retryMaxRes}` : x.maxRes) : '';
    return [x.type || 'SSAI', x.midrolls ? 'midrolls' : null, q].filter(Boolean).join(' · ');
  }
  if (x.kind === 'master') {
    const vars = x.variants != null ? `${x.variants} → ${x.directVariants ?? '?'} variants` : null;
    const c = shortCodecs(x.codecs);
    return [x.cluster || x.node || 'weaver', vars, c].filter(Boolean).join(' · ');
  }
  if (x.kind === 'media') {
    return [x.host, x.files != null ? `${x.files} files` : null, x.hasDna ? '?dna' : null].filter(Boolean).join(' · ');
  }
  return '';
}

function technicalDetails(app, x) {
  const [bText, bTone] = OUTCOME_BADGE[x.outcome] || [x.outcome, ''];
  const fields = [
    ['Path', `${KIND_LABEL[x.kind] || x.kind} (${x.where || '?'})`],
    ['VOD', x.vodId ? `#${x.vodId}` : null],
    ['Channel', x.channel],
    ['HTTP / Latency', [x.status ? `HTTP ${x.status}` : null, typeof x.ms === 'number' ? span(x.ms) : null].filter(Boolean).join(' · ') || null],
    ['GQL op', x.opName],
    ['Token version', x.tokenVersion],
    ['Platform', x.retryPlatform ? `${x.platform || '?'} → ${x.retryPlatform}` : x.platform],
    ['Device-ID / Auth', x.kind === 'gql' ? [`device-id: ${x.hasDeviceId ? 'yes' : 'no'}`, x.loggedIn ? 'logged in' : 'anon', x.authPreserved ? 'auth kept' : null].filter(Boolean).join(' · ') : null],
    ['Headers stripped', x.headersStripped && x.headersStripped.length ? x.headersStripped.join(', ') : null],
    ['Max resolution', x.retryMaxRes ? `${x.maxRes || '?'} → ${x.retryMaxRes}` : x.maxRes],
    ['Max bitrate', x.retryMaxBitrate ? `${bitrateLabel(x.maxBitrate)} → ${bitrateLabel(x.retryMaxBitrate)}` : (x.maxBitrate ? bitrateLabel(x.maxBitrate) : null)],
    ['SSAI options', x.type ? [x.type, x.midrolls ? 'midrolls' : 'no midrolls', x.adBreakDuration ? `break ${x.adBreakDuration}s` : null, x.midrollInterval ? `interval ${x.midrollInterval}s` : null].filter(Boolean).join(' · ') : null],
    ['Weaver node', [x.cluster, x.node, x.nodeType].filter(Boolean).join(' · ') || null],
    ['Variants', x.variants != null ? `${x.variants} weaver → ${x.directVariants ?? '?'} direct` : null],
    ['Direct CDN', x.directHost],
    ['Media / Segment host', [x.host, x.segmentHost].filter(Boolean).join(' → ') || null],
    ['Sliding window', x.files != null ? `${x.files} files · seq ${x.mediaSeq ?? '?'} · offset ${x.contentOffset ?? '?'}s · total ${x.totalDuration ?? '?'}s · endlist=${x.hasEndlist}` : null],
    ['Error', x.error],
  ].filter(([, v]) => v !== null && v !== undefined && v !== '');

  return [
    el('div', { class: 'detail-head' },
      badge(bText, bTone),
      el('b', null, `${KIND_LABEL[x.kind] || x.kind}${x.channel ? ' · ' + x.channel : ''}${x.vodId ? ' #' + x.vodId : ''}`)),
    el('div', { class: 'muted', style: 'margin:4px 0 8px' }, new Date(x.t).toLocaleString()),
    el('div', { class: 'row-actions', style: 'margin-bottom:10px' },
      link('Trace around this event', () => app.go('trace', { stages: ['ssai', 'playlist'], since: x.t - 5000, until: x.t + 10000 })),
      link('Copy JSON', (e) => copy(e.target, JSON.stringify(x, null, 2)))),
    el('div', { class: 'ssai-kv' }, ...fields.map(([k, v]) =>
      el('div', { class: 'ssai-cell' }, el('div', { class: 'muted' }, k), el('div', { class: 'mono' }, String(v))))),
    x.codecs && x.codecs.length ? el('div', { style: 'margin-top:10px' },
      el('div', { class: 'muted', style: 'margin-bottom:4px' }, `Codecs (${x.codecs.length})`),
      el('pre', { class: 'answer-text', style: 'margin:0' }, x.codecs.join('\n'))) : null,
  ].filter(Boolean);
}

export function ssaiTab(app) {
  const box = el('div');
  let listView = null;
  const draw = () => {
    const all = app.d.stats.flatMap((s) => (s.ssai || []).map((x) => Object.assign({ statVod: s.vod }, x)))
      .sort((a, b) => b.t - a.t);

    if (!all.length) {
      box.replaceChildren(
        el('h2', null, 'Twitch VOD SSAI monitoring'),
        muted('No VOD access token or SSAI events recorded in this log yet. Open any Twitch VOD in a tab to record live SSAI telemetry.'),
        el('p', null, link('Open Trace tab (stage: ssai)', () => app.go('trace', { stages: ['ssai'] }))),
      );
      return;
    }

    const gqlAll = all.filter((x) => x.kind === 'gql');
    const gqlSsai = gqlAll.filter((x) => x.outcome !== 'clean');
    const clean = all.filter((x) => x.outcome === 'clean');
    const switched = all.filter((x) => x.outcome === 'switched');
    const masterSwitched = switched.filter((x) => x.kind === 'master');
    const gqlSwitched = switched.filter((x) => x.kind === 'gql');
    const bad = all.filter((x) => x.outcome === 'fallback' || x.outcome === 'unbypassed');
    const degradedGql = gqlSwitched.filter((x) => (x.maxRes && x.retryMaxRes && x.maxRes !== x.retryMaxRes) || (x.maxBitrate && x.retryMaxBitrate && x.retryMaxBitrate < x.maxBitrate));
    const droppedVars = masterSwitched.filter((x) => x.variants != null && x.directVariants != null && x.directVariants < x.variants);
    const latencies = switched.map((x) => x.ms).filter((x) => typeof x === 'number');
    const medMs = median(latencies);
    const maxMs = latencies.length ? Math.max(...latencies) : null;

    const byOutcome = new Map();
    const byConfig = new Map();
    const byChannel = new Map();
    for (const x of all) {
      const ok = `${KIND_LABEL[x.kind] || x.kind} · ${(OUTCOME_BADGE[x.outcome] || [x.outcome])[0]}`;
      byOutcome.set(ok, (byOutcome.get(ok) || 0) + 1);
      if (x.outcome !== 'clean') {
        const cfg = groupKey(x);
        byConfig.set(cfg, (byConfig.get(cfg) || 0) + 1);
      }
      if (x.channel) {
        const ch = byChannel.get(x.channel) || { total: 0, ssai: 0 };
        ch.total++;
        if (x.outcome !== 'clean') ch.ssai++;
        byChannel.set(x.channel, ch);
      }
    }

    const rolloutCard = gqlAll.length
      ? card('SSAI rollout rate', pct(gqlSsai.length, gqlAll.length), `${num(gqlSsai.length)} SSAI of ${num(gqlAll.length)} GQL tokens (${num(clean.length)} direct)`)
      : card('Bypass path', masterSwitched.length ? 'Master fallback' : '—', `${num(masterSwitched.length)} via usher /v1/vod/ (0 GQL tokens seen)`);

    const parityCard = gqlSwitched.length
      ? card('Quality parity', degradedGql.length ? `${num(degradedGql.length)} changed` : 'Preserved',
          degradedGql.length ? 'maxRes or maxBitrate differed on retry' : 'maxRes & maxBitrate identical before/after',
          degradedGql.length ? 'warn' : 'good')
      : masterSwitched.length
        ? card('Variant parity', droppedVars.length ? `${num(droppedVars.length)} fewer` : 'Same count',
            droppedVars.length ? `e.g. ${droppedVars[0].variants} → ${droppedVars[0].directVariants} (anonymous fallback)` : `${masterSwitched[0].variants ?? '?'} → ${masterSwitched[0].directVariants ?? '?'} variants`,
            droppedVars.length ? 'warn' : 'good')
        : card('Quality parity', '—', 'no bypass retries yet');

    listView = longList({
      label: 'SSAI events',
      row: (x) => {
        const [bText, bTone] = OUTCOME_BADGE[x.outcome] || [x.outcome, ''];
        const cls = x.outcome === 'fallback' || x.outcome === 'unbypassed' ? 'bad' : '';
        return el('div', { class: `ssai-row ${cls}` },
          el('span', { class: 't' }, when(x.t)),
          el('span', { class: 's st-ssai' }, KIND_LABEL[x.kind] || x.kind),
          el('span', { class: bTone ? `ssai-out ${bTone}` : 'ssai-out' }, bText),
          el('span', { class: 'w' }, [x.channel, x.vodId ? `#${x.vodId}` : null].filter(Boolean).join(' ') || '—'),
          el('span', { class: 'x' }, rowSummary(x)),
          el('span', { class: 't', style: 'text-align:right' }, typeof x.ms === 'number' ? span(x.ms) : ''));
      },
      detail: (x) => technicalDetails(app, x),
    });
    listView.set(all);

    box.replaceChildren(
      el('section', { class: 'cards' },
        rolloutCard,
        card('Bypass success', switched.length + bad.length ? `${num(switched.length)} / ${num(switched.length + bad.length)}` : 'No SSAI yet',
          bad.length ? `${num(bad.length)} failed or unbypassed` : '100% switched to direct VOD playlist',
          bad.length ? 'bad' : switched.length ? 'good' : ''),
        card('Bypass overhead', medMs !== null ? span(medMs) : '—',
          maxMs !== null ? `median · max ${span(maxMs)}` : 'no bypass retries yet'),
        parityCard),
      el('p', { class: 'muted' },
        'Monitors Twitch\'s VOD SSAI experiment (', el('code', null, 'vod_ssai_options'), ' and ', el('code', null, '/v1/vod/'), ' weaver playlists). Click any event below to inspect its full technical fields. ',
        link('View raw SSAI traces', () => app.go('trace', { stages: ['ssai'] }))),
      el('div', { class: 'cols' },
        el('section', null,
          el('h2', null, 'Events by path & outcome'),
          bars([...byOutcome.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value, text: `${num(value)} (${pct(value, all.length)})` })))),
        el('section', null,
          el('h2', null, 'Weaver clusters & SSAI types'),
          byConfig.size
            ? bars([...byConfig.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([label, value]) => ({ label, value, text: num(value) })))
            : muted('Only clean (non-SSAI) VOD tokens seen so far.'))),
      byChannel.size ? el('section', null,
        el('h2', null, 'SSAI rate by channel'),
        table([
          ['Channel', ([ch]) => ch],
          ['VOD tokens', ([, c]) => num(c.total), 'num'],
          ['Hit SSAI', ([, c]) => num(c.ssai), 'num'],
          ['SSAI %', ([, c]) => pct(c.ssai, c.total), 'num'],
        ], [...byChannel.entries()].sort((a, b) => b[1].ssai - a[1].ssai || b[1].total - a[1].total).slice(0, 20))) : '',
      el('h2', null, `Recent SSAI events (${plural(all.length, 'event')})`),
      listView.el,
    );
  };
  draw();
  return { el: box, refresh: draw, live: true };
}
