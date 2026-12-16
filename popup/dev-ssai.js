// Dev page: the SSAI tab — technical monitoring of Twitch's VOD SSAI rollout
// (vod_ssai_options / elastic-weaver /v1/vod/ playlists) and bypass health.
import { badge, bars, card, el, link, muted, num, plural, span, table, when } from './dev-ui.js';

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '—');
const median = (arr) => {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const bitrateLabel = (kbps) => (kbps ? `${(kbps / 1000).toFixed(1)}M` : '?');

const OUTCOME_BADGE = {
  switched: ['Bypassed', 'good'],
  clean: ['Direct (no SSAI)', ''],
  fallback: ['Bypass failed', 'bad'],
  unbypassed: ['Unbypassed /v1/vod/', 'bad'],
};

const KIND_LABEL = {
  gql: 'GQL token',
  master: 'Master fallback',
  media: 'Media /v1/vod/',
};

function configSummary(x) {
  if (x.kind === 'gql') {
    if (x.outcome === 'clean') return `platform=${x.platform || '?'}${x.hasDeviceId ? ' · device-id' : ' · no device-id'}`;
    return [
      x.type || 'SSAI',
      x.midrolls ? 'midrolls' : 'no midrolls',
      x.adBreakDuration ? `break ${x.adBreakDuration}s` : null,
      x.midrollInterval ? `every ${x.midrollInterval}s` : null,
    ].filter(Boolean).join(' · ');
  }
  if (x.kind === 'master') {
    return [x.cluster || x.node || 'weaver', x.nodeType, x.variants != null ? `${x.variants} → ${x.directVariants ?? '?'} variants` : null, x.directHost].filter(Boolean).join(' · ');
  }
  if (x.kind === 'media') {
    return [x.host, x.files != null ? `${x.files} files` : null, x.totalDuration ? `dur ${Math.round(x.totalDuration)}s` : null, x.hasDna ? '?dna' : null].filter(Boolean).join(' · ');
  }
  return '';
}

function qualitySummary(x) {
  if (x.kind !== 'gql') return x.codecs && x.codecs.length ? x.codecs.slice(0, 2).join(', ') : '—';
  const before = [x.maxRes, x.maxBitrate ? bitrateLabel(x.maxBitrate) : null].filter(Boolean).join(' ');
  if (x.outcome !== 'switched') return before || '—';
  const after = [x.retryMaxRes, x.retryMaxBitrate ? bitrateLabel(x.retryMaxBitrate) : null].filter(Boolean).join(' ');
  if (!before && !after) return '—';
  return before === after ? `${before} (unchanged)` : `${before || '?'} → ${after || '?'}`;
}

function technicalDetails(x) {
  const rows = [
    ['Path', KIND_LABEL[x.kind] || x.kind],
    ['Outcome', x.outcome],
    ['Where', x.where || '?'],
    ['VOD', x.vodId || '—'],
    ['Channel', x.channel || '—'],
    ['GQL op', x.opName],
    ['Token version', x.tokenVersion],
    ['Platform', x.retryPlatform ? `${x.platform || '?'} → ${x.retryPlatform}` : x.platform],
    ['Device-ID in token', x.hasDeviceId === undefined ? null : String(x.hasDeviceId)],
    ['Logged in', x.loggedIn === undefined ? null : String(x.loggedIn)],
    ['Privileged / sub', x.privileged === undefined ? null : (x.retryPrivileged !== undefined && x.retryPrivileged !== x.privileged ? `${x.privileged} → ${x.retryPrivileged}` : String(x.privileged))],
    ['Max resolution', x.retryMaxRes ? `${x.maxRes || '?'} → ${x.retryMaxRes}` : x.maxRes],
    ['Max bitrate', x.retryMaxBitrate ? `${bitrateLabel(x.maxBitrate)} → ${bitrateLabel(x.retryMaxBitrate)}` : (x.maxBitrate ? bitrateLabel(x.maxBitrate) : null)],
    ['Headers stripped', x.headersStripped && x.headersStripped.length ? x.headersStripped.join(', ') : null],
    ['Auth preserved', x.authPreserved === undefined ? null : String(x.authPreserved)],
    ['SSAI type', x.type],
    ['Midrolls', x.midrolls === undefined ? null : String(x.midrolls)],
    ['Ad break / interval', x.adBreakDuration || x.midrollInterval ? `${x.adBreakDuration ?? '?'}s / ${x.midrollInterval ?? '?'}s` : null],
    ['Weaver cluster / node', [x.cluster, x.node, x.nodeType].filter(Boolean).join(' · ') || null],
    ['Variants / direct CDN', x.variants != null ? `${x.variants} → ${x.directVariants ?? '?'}${x.directHost ? ` (${x.directHost})` : ''}` : null],
    ['Codecs', x.codecs && x.codecs.length ? x.codecs.join(' | ') : null],
    ['Media host / segment host', [x.host, x.segmentHost].filter(Boolean).join(' → ') || null],
    ['Sliding window', x.files != null ? `${x.files} files, seq=${x.mediaSeq ?? '?'}, offset=${x.contentOffset ?? '?'}s, total=${x.totalDuration ?? '?'}s, endlist=${x.hasEndlist}` : null],
    ['HTTP status', x.status],
    ['Bypass latency', typeof x.ms === 'number' ? `${x.ms} ms` : null],
    ['Error', x.error],
  ].filter(([, v]) => v !== null && v !== undefined && v !== '');
  return el('div', { class: 'detail-box' },
    table([['Field', ([k]) => k], ['Value', ([, v]) => String(v), 'mono']], rows));
}

export function ssaiTab(app) {
  const box = el('div');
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
    const bad = all.filter((x) => x.outcome === 'fallback' || x.outcome === 'unbypassed');
    const degraded = switched.filter((x) => (x.maxRes && x.retryMaxRes && x.maxRes !== x.retryMaxRes) || (x.maxBitrate && x.retryMaxBitrate && x.retryMaxBitrate < x.maxBitrate));
    const latencies = switched.map((x) => x.ms).filter((x) => typeof x === 'number');
    const medMs = median(latencies);
    const maxMs = latencies.length ? Math.max(...latencies) : null;

    // Breakdowns
    const byOutcome = new Map();
    const byConfig = new Map();
    const byChannel = new Map();
    for (const x of all) {
      const ok = `${KIND_LABEL[x.kind] || x.kind} · ${(OUTCOME_BADGE[x.outcome] || [x.outcome])[0]}`;
      byOutcome.set(ok, (byOutcome.get(ok) || 0) + 1);
      if (x.outcome !== 'clean') {
        const cfg = configSummary(x) || 'unknown';
        byConfig.set(cfg, (byConfig.get(cfg) || 0) + 1);
      }
      if (x.channel) {
        const ch = byChannel.get(x.channel) || { total: 0, ssai: 0 };
        ch.total++;
        if (x.outcome !== 'clean') ch.ssai++;
        byChannel.set(x.channel, ch);
      }
    }

    const eventRows = all.slice(0, 150).map((x) => {
      const [bText, bTone] = OUTCOME_BADGE[x.outcome] || [x.outcome, ''];
      const det = el('details', { class: 'fold' },
        el('summary', null, 'Inspect'),
        technicalDetails(x),
        el('div', { class: 'row-actions' },
          link('Trace around this event', () => app.go('trace', { stages: ['ssai', 'playlist'], since: x.t - 5000, until: x.t + 10000 }))));
      return { x, bText, bTone, det };
    });

    box.replaceChildren(
      el('section', { class: 'cards' },
        card('SSAI rollout rate', gqlAll.length ? pct(gqlSsai.length, gqlAll.length) : '—',
          `${num(gqlSsai.length)} SSAI of ${num(gqlAll.length)} VOD tokens (${num(clean.length)} clean)`),
        card('Bypass success', switched.length + bad.length ? `${num(switched.length)} / ${num(switched.length + bad.length)}` : 'No SSAI yet',
          bad.length ? `${num(bad.length)} failed or unbypassed` : '100% switched to direct VOD playlist',
          bad.length ? 'bad' : switched.length ? 'good' : ''),
        card('Bypass overhead', medMs !== null ? span(medMs) : '—',
          maxMs !== null ? `median · max ${span(maxMs)}` : 'no bypass retries yet'),
        card('Quality parity', degraded.length ? `${num(degraded.length)} changed` : switched.length ? 'Preserved' : '—',
          degraded.length ? 'maxRes or maxBitrate differed on retry' : 'maxRes & maxBitrate identical before/after',
          degraded.length ? 'warn' : switched.length ? 'good' : '')),
      el('p', { class: 'muted' },
        'Monitors Twitch\'s VOD SSAI experiment (', el('code', null, 'vod_ssai_options'), ' and ', el('code', null, '/v1/vod/'), ' weaver playlists) across GQL tokens, master playlists, and media playlists. ',
        link('View raw SSAI traces', () => app.go('trace', { stages: ['ssai'] }))),
      el('div', { class: 'cols' },
        el('section', null,
          el('h2', null, 'Events by path & outcome'),
          bars([...byOutcome.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value, text: `${num(value)} (${pct(value, all.length)})` })))),
        el('section', null,
          el('h2', null, 'SSAI configurations observed'),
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
      table([
        ['Time', (r) => when(r.x.t)],
        ['Path', (r) => KIND_LABEL[r.x.kind] || r.x.kind],
        ['Outcome', (r) => badge(r.bText, r.bTone)],
        ['VOD / Channel', (r) => [r.x.channel, r.x.vodId ? `#${r.x.vodId}` : null].filter(Boolean).join(' ') || '—'],
        ['SSAI / Weaver config', (r) => configSummary(r.x) || '—'],
        ['Quality / Codecs', (r) => qualitySummary(r.x)],
        ['Latency', (r) => (typeof r.x.ms === 'number' ? span(r.x.ms) : '—'), 'num'],
        ['HTTP', (r) => (r.x.status ? String(r.x.status) : '—'), 'num'],
        ['Details', (r) => r.det],
      ], eventRows),
    );
  };
  draw();
  return { el: box, refresh: draw, live: true };
}
