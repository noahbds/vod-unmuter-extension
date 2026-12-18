// Dev version. Pure: what is wrong, from the dev log's summaries. The same
// for the live log and an opened export, so every rule can be tested.
//
// d: { now, vods (saved list, with dev.checks), stats (dev/analysis/aggregate.js, one
// per VOD), runs (storage.local devRuns), bg (the background's lines),
// tools (what the Dev page's tools found) }
import { playedSeconds, watchedWhole } from '../../common/watched-ranges.js';
import { allGone, percentile, requestsOf } from './aggregate.js';
import { lengthsOf } from './awake.js';
import { secondCopy, twitchsOwn } from './contexts.js';
import { regressions } from './failures.js';
import { NEVER_TITLE } from './never.js';
import { folderInfo, parseRanges, ssaiBad } from './signals.js';
import { addSleep, asleepMs, sleepsIn } from './sleep.js';

export const GAP_MS = 50 * 6e4; // auto-save runs every 20 min: a longer silence is a gap
const HUNG_RUN_MS = 2 * 36e5;
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const span = (ms) => (ms == null ? '' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 6e4 ? `${(ms / 1000).toFixed(ms < 1e4 ? 1 : 0)} s` : ms < 36e5 ? `${Math.round(ms / 6e4)} min` : ms < 48 * 36e5 ? `${(ms / 36e5).toFixed(1)} h` : `${(ms / 864e5).toFixed(1)} days`);
// How a run's compression ended. `outcome` is recorded since 2.2.1; before,
// only when it was over, which was also said when the page stopped waiting.
export const COMPRESS_LIMIT_MS = 30 * 6e4; // src/bridge/bridge.js
export const COMPRESS = { none: 'Nothing to compress', running: 'Compressing', done: 'Compressed', timeout: 'Never answered', failed: 'Failed', closed: 'Tab closed', silent: 'No word of its end' };
export function compressOf(r, now) {
  if (!r.finishedAt) return null;
  const ms = r.compressedAt ? r.compressedAt - r.finishedAt : null;
  const kind = r.compress && r.compress.outcome ? r.compress.outcome
    : ms !== null ? (Math.abs(ms - COMPRESS_LIMIT_MS) < 5000 ? 'timeout' : 'done')
      : r.tabClosedAt || r.closedAt ? 'closed' : now - r.finishedAt < COMPRESS_LIMIT_MS + 6e4 ? 'running' : 'silent';
  return { kind, ms, inferred: kind === 'timeout' && !(r.compress && r.compress.outcome), error: r.compress && r.compress.error, freed: r.compress && r.compress.freed, more: !!(r.compress && r.compress.more) };
}
const clockOf = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
export const isRun = (r) => !['installed', 'browser-start', 'browser started', 'failure switches'].includes(r.kind) && !r.reason;

// Every rule: { id, title, what it means, find(d) -> [{ level, at, vod,
// text, filter }] }. level 3: serious, 2: worth a look, 1: good to know.
// `filter` finds its rows in the Trace tab (dev/analysis/signals.js matcher).
export const RULES = [
  { id: 'crash', title: 'The extension crashed', about: 'An uncaught error in the extension\'s own code.', find: (d) => {
    const all = d.stats.flatMap((s) => s.crashes.map((c) => Object.assign({ vod: s.vod }, c)))
      .concat(d.bg.filter((l) => l.stage === 'crash').map((l) => ({ t: l.t, where: l.where, text: l.text, file: l.data && l.data.file, line: l.data && l.data.line, background: true })));
    const by = new Map();
    for (const c of all) { const k = c.text; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    return [...by.values()].map((list) => { const c = list.sort((a, b) => b.t - a.t)[0]; return { level: 3, at: c.t, vod: c.vod, text: `${c.text}${list.length > 1 ? ` (${list.length} times)` : ''}, in the ${c.where}`, filter: { stages: ['crash'] } }; });
  } },
  { id: 'player-error', title: 'The player stopped with an error', about: 'Twitch shows "Error #3000" or the like. "As it is": the file is Twitch\'s own, untouched. "Spliced": the extension put sound into it.', find: (d) => d.stats.filter((s) => (s.playerErrors || []).length).map((s) => {
    const x = s.playerErrors[s.playerErrors.length - 1], n = s.playerErrors.length;
    return { level: 3, at: x.t, vod: s.vod, count: n, text: `${n > 1 ? `${n} times, last ` : ''}at ${clockOf(x.atSec)}${x.seg == null ? '' : `, part ${x.seg}`} (${x.how}): ${x.message}`, filter: { vod: s.vod, stages: ['play'], words: 'the player stopped' } };
  }) },
  { id: 'hang', title: 'A request hung', about: 'No answer for over 30 s. Since 2.2.0 a silent connection is dropped after 30 s and asked again.', find: (d) => d.stats.filter((s) => s.slow.length).map((s) => {
    const worst = s.slow.reduce((a, b) => (b.ms > a.ms ? b : a));
    return { level: worst.ms > 3 * 6e4 ? 3 : 2, at: s.slow[s.slow.length - 1].t, vod: s.vod, count: s.slow.length, text: `${plural(s.slow.length, 'request')} got no answer for up to ${span(worst.ms)}`, filter: { vod: s.vod, stages: ['request'], minMs: 30000 } };
  }) },
  { id: 'lost', title: 'Sound lost', about: 'Restorable at one check, deleted by Twitch at the next, and not saved.', find: (d) => d.vods.flatMap((v) => ((v.dev && v.dev.checks) || []).filter((c) => c.lost > 0)
    .map((c) => ({ level: 3, at: c.at, vod: v.vod, count: c.lost, text: `${plural(c.lost, 'part')} deleted by Twitch before being saved${c.gap ? `, in the ${span(c.gap)} since the check before` : ''}`, filter: { vod: v.vod, stages: ['check'], words: 'deleted' } }))) },
  { id: 'gone-first', title: 'Sound gone before the first check', about: 'Twitch had already deleted it when auto-save (or you) first looked: nothing could save it any more.', find: (d) => {
    const all = vodList(d), list = all.filter((v) => v.goneFirst), sum = (k) => all.reduce((n, v) => n + v[k], 0), n = sum('goneFirst'), of = sum('muted');
    return n ? [{ level: n >= of / 10 ? 2 : 1, at: Math.max(...list.map((v) => v.last)), count: n, text: `${n.toLocaleString('en')} of ${of.toLocaleString('en')} muted parts, in ${plural(list.length, 'VOD')}`, tab: 'channels' }] : [];
  } },
  { id: 'not-saved', title: 'A part could not be saved', about: 'Restorable, but no quality could be downloaded.', find: (d) => d.stats.filter((s) => s.notSaved).map((s) => ({ level: 2, at: s.last, vod: s.vod, count: s.notSaved, text: `${plural(s.notSaved, 'time')}, a restorable part could not be downloaded in any quality`, filter: { vod: s.vod, stages: ['save'], words: 'no quality' } })) },
  { id: 'storage-full', title: 'Storage full', about: 'Saving stopped: your storage limit, or the browser\'s.', find: (d) => d.stats.flatMap((s) => s.saves.filter((x) => x.storageFull || x.limitReached).slice(-1).map((x) => ({ level: x.storageFull ? 3 : 2, at: x.t, vod: s.vod, text: x.storageFull ? 'the browser had no room left' : 'the storage limit of the settings was reached', filter: { vod: s.vod, stages: ['save'] } }))) },
  { id: 'never', title: 'Something that must never happen', about: 'A rule that always holds was broken: a bug, whatever the rest says.', find: (d) => d.stats.flatMap((s) => {
    const by = new Map();
    for (const b of s.broken || []) { if (!by.has(b.id)) by.set(b.id, []); by.get(b.id).push(b); }
    return [...by].map(([id, l]) => { const x = l[l.length - 1]; return { level: 3, at: x.t, vod: s.vod || undefined, count: l.length, text: `${NEVER_TITLE[id]}${x.seg === undefined ? '' : `, part ${x.seg}`}: ${x.text}`, filter: { vod: s.vod, stages: [x.stage], since: x.t - 10000, until: x.t + 10000 } }; });
  }) },
  { id: 'twitch-changed', title: 'Twitch answered something new', about: 'A tag, a quality, a file name or a missing field this version has never seen. Looked at in each playlist, names only.', find: (d) => {
    const by = new Map();
    for (const s of d.stats) for (const x of s.strange || []) { const y = by.get(x.what) || { n: 0, t: 0 }; y.n++; if (x.t > y.t) Object.assign(y, { t: x.t, vod: s.vod }); by.set(x.what, y); }
    return [...by].map(([what, y]) => ({ level: /^missing|shape/.test(what) ? 3 : 2, at: y.t, count: y.n, text: `${what}, in ${plural(y.n, 'VOD')}`, filter: { vod: y.vod, stages: ['answer'] } }));
  } },
  { id: 'vod-ssai', title: 'Twitch VOD SSAI', about: 'Twitch VOD SSAI (/v1/vod/ tokenized playlists) hides -muted segment names. The extension switches back to the direct VOD playlist; any fallback or unbypassed playlist means muted parts stay muted.', find: (d) => {
    const all = d.stats.flatMap((s) => s.ssai || []);
    if (!all.length) return [];
    const switched = all.filter((x) => x.outcome === 'switched');
    const bad = all.filter(ssaiBad);
    const clean = all.filter((x) => x.outcome === 'clean');
    const degraded = switched.filter((x) => (x.maxRes && x.retryMaxRes && x.maxRes !== x.retryMaxRes) || (x.maxBitrate && x.retryMaxBitrate && x.retryMaxBitrate < x.maxBitrate));
    const out = [];
    if (bad.length) {
      const last = bad.reduce((a, b) => (b.t > a.t ? b : a));
      const unbypassed = bad.filter((x) => x.outcome === 'unbypassed').length;
      const fallback = bad.filter((x) => x.outcome === 'fallback').length;
      out.push({
        level: 3, at: last.t, count: bad.length,
        text: [unbypassed && `${plural(unbypassed, 'unbypassed /v1/vod/ playlist')}`, fallback && `${plural(fallback, 'bypass retry')} failed`].filter(Boolean).join(', '),
        tab: 'ssai',
      });
    }
    if (degraded.length) {
      const last = degraded.reduce((a, b) => (b.t > a.t ? b : a));
      out.push({
        level: 2, at: last.t, count: degraded.length,
        text: `bypass changed token quality cap ${plural(degraded.length, 'time')} (${last.maxRes || '?'} → ${last.retryMaxRes || '?'})`,
        tab: 'ssai',
      });
    }
    if (switched.length) {
      const last = switched.reduce((a, b) => (b.t > a.t ? b : a));
      const gqlN = switched.filter((x) => x.kind === 'gql').length;
      const masterN = switched.filter((x) => x.kind === 'master').length;
      const times = switched.map((x) => x.ms).filter((x) => typeof x === 'number');
      const avg = times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null;
      const hitRate = clean.length + gqlN ? ` · ${Math.round((100 * gqlN) / (clean.length + gqlN))}% SSAI rollout rate` : '';
      out.push({
        level: 1, at: last.t, count: switched.length,
        text: `bypassed ${plural(switched.length, 'time')} (${[gqlN && `${gqlN} GQL`, masterN && `${masterN} master fallback`].filter(Boolean).join(', ')})${avg !== null ? `, avg ${span(avg)}` : ''}${hitRate}`,
        tab: 'ssai',
      });
    }
    return out;
  } },
  { id: 'worse', title: 'Worse than the version before', about: 'A rate of the Speed tab went up by over 30% with the newest version, over enough requests or parts to count on.', find: (d) => regressions(d).map((x) => ({ level: x.mix ? 1 : 2, at: d.now, text: `${x.label}: ${Math.round((x.by - 1) * 100)}% more than in ${x.from}${x.mix ? `, but ${Math.round(x.mix.is * 100)}% of its saved parts came from a video file, against ${Math.round(x.mix.was * 100)}% before: other VODs, not a slower version` : ''}`, tab: 'speed' })) },
  { id: 'auto-failed', title: 'Auto-save failed on a VOD', about: 'The run gave up on it; a later run tries again.', find: (d) => d.stats.flatMap((s) => {
    const bad = s.auto.filter((a) => !a.ok);
    return bad.length ? [{ level: 2, at: bad[bad.length - 1].t, vod: s.vod, count: bad.length, text: `${plural(bad.length, 'time')}: ${bad[bad.length - 1].error || 'no reason given'}`, filter: { vod: s.vod, stages: ['auto-save'] } }] : [];
  }) },
  { id: 'gap', title: 'No auto-save for a while', about: 'Nothing ran for over 50 min: the computer was asleep or off, or the browser closed.', find: (d) => runsOf(d).filter((r) => r.isRun && r.gap > GAP_MS)
    .map((r) => ({ level: r.gap - (r.gapAsleep || 0) > 6 * 36e5 ? 2 : 1, at: r.at, text: `nothing ran for ${span(r.gap)}${r.gapAsleep ? `, ${span(r.gapAsleep)} of it asleep` : ''}`, tab: 'runs' })) },
  { id: 'skipped-run', title: 'A run was skipped', about: 'The one before wasn\'t over.', find: (d) => {
    const list = d.runs.filter((r) => /^skipped/.test(r.result || ''));
    return list.length ? [{ level: 1, at: list[list.length - 1].at, count: list.length, text: `${plural(list.length, 'run')} skipped because the previous one was still going`, tab: 'runs' }] : [];
  } },
  { id: 'stuck-run', title: 'A run never finished', about: 'VODs were sent to a Twitch tab, which never said it was done.', find: (d) => d.runs.filter((r) => r.work && r.work.length && !r.finishedAt && (r.closedAt || d.now - r.at - asleepMs(sleepsOf(d), r.at, d.now) > HUNG_RUN_MS))
    .map((r) => ({ level: 2, at: r.at, text: `${plural(r.work.length, 'VOD')} sent, ${(r.vods || []).length} done, then ${r.closedAt ? 'the Twitch tab was closed' : 'silence'}`, tab: 'runs' })) },
  { id: 'compress-timeout', title: 'Compression never answered', about: 'The page stopped waiting after 30 min. What was saved is safe, only bigger than it should be.', find: (d) => {
    const list = d.runs.filter((r) => { const c = compressOf(r, d.now); return c && c.kind === 'timeout'; });
    return list.length ? [{ level: 3, at: list[list.length - 1].at, count: list.length, text: `after ${plural(list.length, 'run')}, compressing gave no answer for 30 min`, tab: 'compression' }] : [];
  } },
  { id: 'compress-stall', title: 'Compression stood still', about: 'The same part, at the same step, for over a minute. A part takes well under a second.', find: (d) => stuckIn(d, (x) => !x.what, ['compress']) },
  { id: 'stuck', title: 'Something else stood still', about: 'A check, a save, a storage call or a lock with nothing new for over a minute, the computer awake.', find: (d) => stuckIn(d, (x) => x.what, ['check', 'save', 'storage']) },
  { id: 'unanswered', title: 'A message got no good answer', about: 'The extension\'s parts ask each other: no reply, one that came late, or an error. After 20 s the storage is taken for unavailable.', find: (d) => {
    const list = d.stats.flatMap((s) => s.messages || []), by = {};
    for (const m of list) { const k = `${m.from} → ${m.to}, ${m.what}`; (by[k] || (by[k] = [])).push(m); }
    return Object.entries(by).map(([k, l]) => ({ level: l.some((m) => m.outcome === 'none') ? 2 : 1, at: Math.max(...l.map((m) => m.t)), count: l.length, text: `${k}: ${['none', 'late', 'error'].map((o) => [l.filter((m) => m.outcome === o).length, { none: 'without an answer', late: 'late', error: 'failed' }[o]]).filter(([n]) => n).map((x) => x.join(' ')).join(', ')}`, filter: { stages: ['message'], words: l[0].what } }));
  } },
  { id: 'conflict', title: 'Another script replaces the same things', about: 'Another extension, or Twitch, also replaced "fetch" or "Worker". Often harmless; worth knowing when a VOD stays muted or the player breaks.', find: (d) => {
    const by = new Map();
    for (const s of d.stats) for (const c of s.conflicts || []) if (!twitchsOwn(c)) by.set(`${c.what} ${c.when}`, c);
    return [...by.values()].map((c) => ({ level: c.when === 'after' || secondCopy(c) ? 2 : 1, at: c.t, text: secondCopy(c) ? `a second copy of VOD Unmuter runs in the same page: turn off the other install (${c.where})` : `${c.what}, ${c.when} this extension (${c.where})`, filter: { stages: ['conflict'] } }));
  } },
  { id: 'sound-sample', title: 'Saved sound failed its test', about: 'A few parts picked at random are decoded after each compression.', find: (d) => d.stats.flatMap((s) => {
    const bad = (s.sounds || []).filter((x) => x.unreadable.length || x.silent.length || x.gaps.length), x = bad[bad.length - 1];
    return x ? [{ level: x.unreadable.length ? 3 : 2, at: x.t, vod: s.vod, count: bad.length, text: [['can\'t be decoded', x.unreadable], ['silent', x.silent], ['not following the part before', x.gaps.map((g) => g.num)]].filter(([, l]) => l.length).map(([t, l]) => `part ${l.join(', ')} ${t}`).join('; '), filter: { vod: s.vod, stages: ['sound'] } }] : [];
  }) },
  { id: 'encoder-restart', title: 'The encoder was started again', about: 'It stopped answering for 30 s, or crashed. The part is encoded again; after three failures in a row compressing waits for the next run.', find: (d) => d.stats.filter((s) => (s.restarts || []).length).map((s) => {
    const n = (k) => s.restarts.filter((x) => x.kind === k).length, failed = n('failed'), gaveUp = n('gaveUp');
    return { level: gaveUp ? 2 : 1, at: s.restarts[s.restarts.length - 1].t, vod: s.vod || undefined, count: s.restarts.length, text: [`${plural(n('restart'), 'time')}`, failed && `${plural(failed, 'part')} left lossless`, gaveUp && `given up ${plural(gaveUp, 'time')}`].filter(Boolean).join(', '), tab: 'compression' };
  }) },
  { id: 'compress-failed', title: 'Some parts could not be compressed', about: 'They stay as they were downloaded: they play, but take more room.', find: (d) => d.stats.flatMap((s) => {
    const x = s.compress[s.compress.length - 1];
    return x && (x.failed || x.quota) ? [{ level: 2, at: x.t, vod: s.vod, count: x.failed, text: x.quota ? 'the browser had no room left to write them' : plural(x.failed, 'part'), filter: { vod: s.vod, stages: ['compress'] } }] : [];
  }) },
  { id: 'late-alarm', title: 'The browser rang late', about: 'An alarm came long after its time. The sleep a Twitch tab saw is taken off, but with no Twitch tab open the computer\'s sleep isn\'t seen, and Firefox stops an alarm\'s countdown while the computer sleeps: then it is most often sleep too.', find: (d) => {
    const sleeps = sleepsOf(d);
    const late = Object.entries((d.life && d.life.alarms) || {}).flatMap(([name, a]) => (a.late || []).map((x) => Object.assign({ name }, x, { ms: x.ms - asleepMs(sleeps, x.at - x.ms, x.at) }))).filter((x) => x.ms > 5 * 6e4).sort((a, b) => a.at - b.at);
    const worst = late.reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0 });
    return late.length ? [{ level: 1, at: late[late.length - 1].at, count: late.length, text: `${plural(late.length, 'time')}, up to ${span(worst.ms)} (${worst.name})${/Firefox\//.test(d.userAgent || '') ? ': in Firefox, most likely sleep no Twitch tab saw' : ''}`, tab: 'state' }] : [];
  } },
  { id: 'twitch-busy', title: 'Twitch was busy', about: 'Answers 429 or 5xx: the extension slows down and asks again.', find: (d) => d.stats.filter((s) => s.busy).map((s) => ({ level: s.busy > 20 ? 2 : 1, at: s.last, vod: s.vod, count: s.busy, text: `${plural(s.busy, 'busy answer')}`, filter: { vod: s.vod, stages: ['request'], status: 'bad' } })) },
  { id: 'network', title: 'Network errors', about: 'The connection failed, or an answer broke off.', find: (d) => d.stats.filter((s) => s.netErrors).map((s) => ({ level: s.netErrors > 10 ? 2 : 1, at: s.last, vod: s.vod, count: s.netErrors, text: `${plural(s.netErrors, 'request')} failed`, filter: { vod: s.vod, stages: ['request'], status: 'error' } })) },
  { id: 'unknown', title: 'A check got no verdict', about: 'Twitch gave no usable answer for a file after several tries.', find: (d) => d.stats.filter((s) => s.unknown).map((s) => ({ level: 1, at: s.last, vod: s.vod, count: s.unknown, text: `${plural(s.unknown, 'file')} never answered`, filter: { vod: s.vod, stages: ['request'], words: 'no answer after' } })) },
  { id: 'twice', title: 'Downloaded twice', about: 'The same part, downloaded more than once to save it.', find: (d) => d.stats.map((s) => [s, Object.values(s.downloads).filter((n) => n > 1).length]).filter(([, n]) => n)
    .map(([s, n]) => ({ level: 1, at: s.last, vod: s.vod, count: n, text: `${plural(n, 'part')} downloaded more than once to save ${n === 1 ? 'it' : 'them'}`, filter: { vod: s.vod, stages: ['request'], kind: 'save', status: '200' } })) },
  { id: 'despite-audio', title: 'A big file instead of the small one', about: 'Twitch still had the small audio-only file, but a bigger one was downloaded.', find: (d) => d.stats.filter((s) => s.despiteAudio).map((s) => ({ level: 1, at: s.last, vod: s.vod, count: s.despiteAudio, text: `${plural(s.despiteAudio, 'part')} saved from a bigger file although audio-only existed`, filter: { vod: s.vod, stages: ['save'], words: '"audioOnly":"exists"' } })) },
  { id: 'all-gone', title: 'Nothing left on Twitch', about: 'Every file asked for was already deleted. Normal for older VODs.', find: (d) => {
    const list = d.stats.filter((s) => s.vod && allGone(s)).sort((a, b) => b.last - a.last);
    return list.length ? [{ level: 1, at: list[0].last, count: list.length, requests: list.reduce((n, s) => n + requestsOf(s), 0), text: `${plural(list.length, 'VOD')}: every file was already deleted (${list.reduce((n, s) => n + requestsOf(s), 0).toLocaleString('en')} requests to find out)`, tab: 'vods', result: 'gone' }] : [];
  } },
  { id: 'room', title: 'Saving waited for room', about: 'At most 45 MB is downloaded at once, to keep memory low.', find: (d) => {
    const list = d.stats.filter((s) => s.gate.max > 5000);
    return list.map((s) => ({ level: 1, at: s.last, vod: s.vod, count: s.gate.n, text: `${plural(s.gate.n, 'download')} waited, up to ${span(s.gate.max)}`, filter: { vod: s.vod, stages: ['limit'], words: 'waited' } }));
  } },
  { id: 'sound', title: 'Saved sound with a problem', about: 'From the last sound check of each VOD.', find: (d) => {
    const last = new Map();
    for (const t of d.tools) if (t.tool === 'sound check' && t.result && !t.error) last.set(t.vod, t);
    return [...last.values()].filter((t) => soundProblems(t.result).length).map((t) => ({ level: t.result.unreadable.length ? 3 : 2, at: t.at, vod: t.vod, text: soundProblems(t.result).join(', '), tab: 'vod' }));
  } },
  { id: 'storage', title: 'Saved audio storage has a problem', about: 'From the last storage check.', find: (d) => {
    const t = d.tools.filter((x) => x.tool === 'storage check' && x.result).pop();
    return t ? t.result.problems.map((p) => ({ level: /can't be/.test(p.kind || p) ? 3 : 2, at: t.at, count: p.count, text: p.kind ? `${p.count} ${p.kind}` : String(p), tab: 'storage' })) : [];
  } },
  { id: 'faults', title: 'Failure switches were on', about: 'Failures made up from the Tools tab. They aren\'t counted as problems above.', find: (d) => {
    const n = d.stats.reduce((a, s) => a + s.faults, 0);
    const last = Math.max(0, ...d.stats.filter((s) => s.faults).map((s) => s.last));
    return n ? [{ level: 1, at: last, count: n, text: `${plural(n, 'failure')} made up`, filter: { stages: ['fault'] } }] : [];
  } },
];

function stuckIn(d, want, stages) {
  return d.stats.map((s) => [s, (s.stalls || []).filter(want)]).filter(([, l]) => l.length).map(([s, l]) => {
    const x = l.reduce((a, b) => (b.ms > a.ms ? b : a));
    return { level: x.ms >= 5 * 6e4 ? 3 : 2, at: l[l.length - 1].t, vod: s.vod || undefined, count: l.length, text: `${x.num == null ? '' : `part ${x.num}, `}${x.step}: ${span(x.ms)} or more`, filter: { vod: s.vod || undefined, stages, words: 'stalled' } };
  });
}

// What a sound check found wrong. Holes at the joins only count when they
// are clearly more common there than in the middle of the parts.
export function soundProblems(r) {
  const out = [];
  if (r.unreadable.length) out.push(`${plural(r.unreadable.length, 'part')} can't be decoded`);
  if (r.gaps.length) out.push(`${plural(r.gaps.length, 'join')} with missing or repeated time`);
  const usual = r.elsewhere.tested ? r.elsewhere.holes / r.elsewhere.tested : 0;
  if (r.holes.length > 1 && r.holes.length / Math.max(1, r.joins) > 3 * usual + 0.02) out.push(`a short silence at ${plural(r.holes.length, 'join')} of ${r.joins}`);
  return out;
}

// Every problem, worst first, then newest: [{ rule, title, about, level, … }].
export function findings(d) {
  const out = [];
  for (const r of RULES) {
    try { for (const f of r.find(d)) out.push(Object.assign({ rule: r.id, title: r.title, about: r.about }, f)); } catch (e) { out.push({ rule: r.id, title: r.title, about: r.about, level: 1, at: 0, text: `this rule could not run on this log: ${e.message}` }); }
  }
  return out.sort((a, b) => b.level - a.level || b.at - a.at);
}

const addUp = (into, from) => { for (const [k, n] of Object.entries(from || {})) into[k] = (into[k] || 0) + n; return into; };
export function totals(d) {
  const t = { requests: 0, bytes: 0, bytesBy: {}, kinds: {}, hist: {}, handed: 0, lines: 0, vods: 0, savedFrom: {}, versions: {}, play: { total: 0, how: {} }, downloadsAgain: 0, stages: {} };
  for (const s of d.stats) {
    t.requests += requestsOf(s);
    t.bytes += s.bytes;
    t.handed += s.handed;
    t.lines += s.lines;
    if (s.vod) t.vods++;
    addUp(t.bytesBy, s.bytesBy);
    addUp(t.savedFrom, s.savedFrom);
    addUp(t.versions, s.versions);
    addUp(t.stages, s.stages);
    for (const [k, v] of Object.entries(s.kinds)) addUp(t.kinds[k] || (t.kinds[k] = {}), v);
    for (const [k, v] of Object.entries(s.hist)) addUp(t.hist[k] || (t.hist[k] = {}), v);
    t.play.total += s.play.total;
    addUp(t.play.how, s.play.how);
    t.downloadsAgain += Object.values(s.downloads).reduce((n, x) => n + Math.max(0, x - 1), 0);
  }
  const all = Object.values(t.hist).reduce((a, h) => addUp(a, h), {});
  t.ms = { median: percentile(all, 0.5), slow: percentile(all, 0.95) };
  t.msBy = Object.fromEntries(Object.entries(t.hist).map(([k, h]) => [k, { median: percentile(h, 0.5), slow: percentile(h, 0.95) }]));
  t.saved = { vods: d.vods.filter((v) => v.segments > 0).length, parts: d.vods.reduce((n, v) => n + (v.segments || 0), 0), bytes: d.vods.reduce((n, v) => n + (v.bytes || 0), 0) };
  const vods = vodList(d), sum = (k) => vods.reduce((n, v) => n + v[k], 0);
  t.sound = { muted: sum('muted'), goneFirst: sum('goneFirst'), lost: sum('lost') };
  return t;
}

// ---- VODs
export const RESULTS = {
  failed: 'Failed', partly: 'Partly saved', removed: 'Saved, then deleted here', notsaved: 'Not saved', saved: 'Saved', gone: 'All deleted', unmuted: 'Nothing muted', live: 'Still live', unchecked: 'Muted, not checked yet', unknown: 'Not known',
};
// What auto-save's own record of a VOD says (autoState.vods, kept 61 days;
// background/run-results.js, twitch-vods.js), also for those whose lines are gone.
function recordOf(d, vodId) {
  const r = d.autoState && d.autoState.vods && d.autoState.vods[vodId];
  if (!r) return null;
  const checked = !!(r.lastRun || (r.done && r.muted)); // (done without a run: all of it was saved while you watched)
  return { vodId: String(vodId), channel: r.channel || '', title: r.title || '', endedAt: r.endedAt || null, createdAt: Date.parse(r.createdAt) || null, live: !!r.live, at: r.lastRun || 0, muted: r.muted || 0, mutedSeconds: r.mutedSeconds || 0, restorable: checked ? r.restorable || 0 : null, saved: r.saved || 0, error: r.error || '', skip: r.skip || '', quiet: !r.muted && (r.mutedSeconds === 0 || !!r.done || (!!r.lastRun && !r.error)) };
}
// Of a VOD known only from auto-save's record (or the mute watch's: none).
function resultOf(rec, savedHere, watch) {
  const early = (rec && rec.live) || (!rec && watch && watch.live) ? 'live' : (rec && (rec.muted || rec.mutedSeconds)) || (watch && watch.mutedSec) ? 'unchecked' : 'unknown';
  if (!rec) return early;
  if (rec.error) return 'failed';
  if (rec.muted && rec.restorable === 0) return 'gone';
  if (rec.skip === 'deleted' || (rec.saved && savedHere)) return 'removed';
  if (rec.saved) return rec.saved >= rec.restorable ? 'saved' : 'partly';
  return rec.restorable ? 'notsaved' : early === 'unknown' && rec.quiet ? 'unmuted' : early;
}
// Muted parts whose original was already deleted when they were first
// checked: nothing could have saved them. The check history says which, per
// check; without one, what was never seen there.
function goneFirstOf(v) {
  if (v.checks.length) return v.checks.reduce((n, c) => n + (c.firstDeleted || 0), 0);
  if (v.restorable === null) return 0;
  const seen = ((v.stat && v.stat.checks) || []).map((c) => c.restorable).concat(((v.stat && v.stat.auto) || []).map((a) => a.restorable || 0));
  return Math.max(0, v.muted - Math.max(v.restorable, v.savedParts, v.rec ? v.rec.saved : 0, ...seen));
}
// Every VOD traced, saved, watched for muting or known to auto-save, newest
// activity first. Only those with a folder (`key`) have a page of their own.
export function vodList(d) {
  const by = new Map();
  const at = (key) => { if (!by.has(key)) by.set(key, { key, stat: null, saved: null }); return by.get(key); };
  for (const s of d.stats) if (s.vod) at(s.vod).stat = s;
  for (const v of d.vods) if (v.segments > 0 || (v.dev && v.dev.checks && v.dev.checks.length) || by.has(v.vod)) at(v.vod).saved = v;
  const watches = new Map(Object.values(d.muteWatch || {}).map((w) => [String(w.vodId), w]));
  const recorded = new Set(); // (by Twitch id)
  const out = [...by.values()].map((v) => {
    const { stat: s, saved: r } = v;
    const f = folderInfo(v.key);
    const checks = (r && r.dev && r.dev.checks) || [];
    const auto = s && s.auto[s.auto.length - 1];
    const done = s && s.checks[s.checks.length - 1];
    const last = checks[checks.length - 1];
    v.vodId = String((r && r.vodId) || (s && s.vodId) || '');
    const rec = v.rec = recordOf(d, v.vodId);
    if (rec) recorded.add(v.vodId);
    v.channel = (r && r.channel) || (s && s.channel) || f.channel || (rec && rec.channel) || '';
    v.title = (r && r.title) || (s && s.title) || (rec && rec.title) || '';
    v.streamedAt = (r && r.streamedAt) || f.streamedAt || null;
    v.endedAt = (last && last.endedAt) || (s && s.endedAt) || (rec && rec.endedAt) || null;
    v.watch = watches.get(v.vodId) || null;
    if (v.watch) watches.delete(v.vodId);
    v.checks = checks;
    v.lost = checks.reduce((n, c) => n + (c.lost || 0), 0);
    v.muted = (last && last.muted) || (auto && auto.muted) || (done && done.muted) || (s && s.muted) || (r && r.muted) || (rec && rec.muted) || 0;
    v.restorable = last ? last.restorable : auto && auto.restorable !== undefined ? auto.restorable : done ? done.restorable : rec && rec.muted ? rec.restorable : null;
    v.savedParts = (r && r.segments) || 0;
    v.goneFirst = goneFirstOf(v);
    v.last = Math.max((s && s.last) || 0, (last && last.at) || 0, (rec && rec.at) || 0);
    const tried = s && (s.saves.length || s.notSaved);
    const once = (s && (s.saves.some((x) => x.added > 0) || s.auto.some((x) => x.saved > 0))) || (rec && (rec.saved > 0 || rec.skip === 'deleted'));
    v.result = v.savedParts > 0 && v.savedParts >= (v.restorable || 0) ? 'saved' : v.savedParts > 0 ? 'partly'
      : once ? 'removed' : v.restorable > 0 ? (tried ? 'failed' : 'notsaved') : auto && !auto.ok ? 'failed'
        : v.muted > 0 && (v.restorable === 0 || (s && allGone(s))) ? 'gone' : v.muted > 0 || !s ? 'unknown' : s.stages.playlist ? 'unmuted' : 'unknown';
    if (s && allGone(s) && !v.savedParts && !once) v.result = 'gone';
    if (v.result === 'unknown') v.result = resultOf(rec, true, v.watch);
    return v;
  });
  const here = d.page !== false; // the saved VODs are known
  for (const id of new Set([...watches.keys(), ...Object.keys((d.autoState && d.autoState.vods) || {}).filter((x) => !recorded.has(x))])) {
    const w = watches.get(id) || null, rec = recordOf(d, id);
    const v = { key: '', vodId: id, channel: (rec && rec.channel) || (w && w.channel) || '', title: (rec && rec.title) || '', stat: null, saved: null, watch: w, rec, checks: [], lost: 0, muted: rec ? rec.muted : 0, restorable: rec && rec.muted ? rec.restorable : null, savedParts: !here && rec ? rec.saved : 0,
      endedAt: (w && w.endedAt) || (rec && rec.endedAt) || null, streamedAt: rec ? rec.createdAt : null, last: Math.max((w && w.lastAt) || 0, (rec && (rec.at || rec.endedAt)) || 0), result: resultOf(rec, here, w) };
    v.goneFirst = goneFirstOf(v);
    out.push(v);
  }
  return out.sort((a, b) => b.last - a.last);
}

// What auto-save leaves alone because you don't need it (extension/
// leave-alone.js), and the VODs you are partway through: [{ vodId, key,
// channel, title, reason ('deleted', 'watched', ''), at, played, length }].
export const LEFT_ALONE = { deleted: 'You deleted it', watched: 'You watched it whole', '': 'Not yet' };
export function leftAlone(d, vods = vodList(d)) {
  const state = d.autoState || {}, recs = state.vods || {}, deleted = state.deleted || {}, watched = d.watched || {};
  const byId = new Map(vods.filter((v) => v.vodId).map((v) => [String(v.vodId), v]));
  const ids = new Set([...Object.keys(deleted), ...Object.keys(watched), ...Object.keys(recs).filter((id) => recs[id].skip)]);
  return [...ids].map((id) => {
    const rec = recs[id] || {}, v = byId.get(id) || {}, w = watched[id];
    const length = rec.length || 0, played = w ? playedSeconds(w.played, length || Infinity) : 0;
    const reason = deleted[id] ? 'deleted' : rec.skip === 'watched' || (w && !rec.live && watchedWhole(w.played, length)) ? 'watched' : '';
    return { vodId: id, key: v.key || '', channel: v.channel || rec.channel || '', title: v.title || rec.title || '', reason, at: deleted[id] || (w && w.at) || 0, played, length, live: !!rec.live, stretches: w ? w.played : [] };
  }).sort((a, b) => !a.reason - !b.reason || b.at - a.at);
}

// Each muted part of a VOD, from its traces: [{ num, start, state, from,
// source, asked, seen, requests }], by number. `allSaved`: the VOD's record
// says so, but not how each part is stored (older exports). `known`: `stored` is all
// there is now, so a part saved once and not in it was deleted since.
export const PART_STATES = { saved: 'Saved', compressed: 'Saved, compressed', removed: 'Saved, then deleted here', restorable: 'Restorable, not saved', failed: 'Failed', gone: 'Deleted by Twitch', skipped: 'Not checked' };
export function partMap(lines, stored = [], allSaved = false, known = false) {
  const parts = new Map();
  const at = (n) => { if (!parts.has(n)) parts.set(n, { num: n, state: 'skipped', seen: 0 }); return parts.get(n); };
  for (const l of lines) {
    if (l.stage === 'playlist' && l.data && l.data.mutedParts) for (const n of parseRanges(l.data.mutedParts)) at(n);
    if (typeof l.seg !== 'number') continue;
    const d = l.data || {};
    if (l.stage === 'check' && /^part \d+: /.test(l.text) && (d.asked || d.verdict)) {
      const p = at(l.seg);
      Object.assign(p, { source: d.source, start: d.startSec, duration: d.durationSec, asked: d.asked, checkedAt: l.t, checkMs: d.ms - (l.asleep || 0), verdict: d.verdict });
      if (!p.savedAt) p.state = d.source ? 'restorable' : d.unknown ? 'failed' : 'gone';
    } else if (l.stage === 'save' && /^part \d+ saved/.test(l.text)) Object.assign(at(l.seg), { state: 'saved', from: d.from, savedAt: l.t, bytes: d.storedBytes, downloaded: d.downloadedBytes, audioOnly: d.audioOnly });
    else if (l.stage === 'save' && /no quality could be downloaded/.test(l.text)) { const p = at(l.seg); if (!p.savedAt) p.state = 'failed'; p.error = l.text; }
  }
  for (const l of lines) if (typeof l.seg === 'number' && parts.has(l.seg)) parts.get(l.seg).seen++;
  for (const s of stored) Object.assign(at(s.num), { state: s.fmt === 'aac' && s.kbps ? 'compressed' : 'saved', bytes: s.bytes, fmt: s.fmt, kbps: s.kbps });
  if (known) { const now = new Set(stored.map((s) => s.num)); for (const p of parts.values()) if (p.state === 'saved' && !now.has(p.num)) p.state = 'removed'; }
  if (allSaved && !stored.length) for (const p of parts.values()) if (p.state === 'restorable') p.state = 'saved';
  return [...parts.values()].sort((a, b) => a.num - b.num);
}

// A VOD's story: [{ t, ms, kind, text, bad }], oldest first.
export function timeline(v, traces = [], bg = []) {
  const out = [];
  const add = (t, kind, text, more) => { if (t) out.push(Object.assign({ t, kind, text }, more)); };
  add(v.streamedAt, 'stream', 'stream started');
  add(v.endedAt, 'stream', 'stream ended');
  const s = v.stat;
  const after = (t) => (v.endedAt && t > v.endedAt ? `, ${span(t - v.endedAt)} after the stream` : '');
  for (const e of (v.watch && v.watch.events) || []) if (e.mutedSec > 0) add(e.at, 'mute', `${e.mutedSec} s muted by Twitch${e.prevAt ? '' : ' (already at the first look)'}${after(e.at)}`);
  for (const c of (v.watch && v.watch.checks) || []) add(c.at, 'run', `new muting seen: auto-save run asked (${c.result})`);
  const seen = new Set();
  for (const c of v.checks) {
    seen.add(Math.round(c.at / 5000));
    add(c.at, 'check', `${c.where || (c.auto ? 'auto-save' : 'player')} check: ${c.restorable}/${c.muted} restorable${c.lost ? `, ${c.lost} lost since the check before` : ''}${c.firstDeleted ? `, ${c.firstDeleted} already deleted` : ''}${after(c.at)}`, { bad: c.lost > 0 });
  }
  for (const c of (s && s.checks) || []) if (![-1, 0, 1].some((n) => seen.has(Math.round(c.t / 5000) + n))) add(c.t, 'check', `${c.where} check: ${c.restorable}/${c.muted} restorable${c.unknown ? `, ${c.unknown} unknown` : ''}${after(c.t)}`, { ms: c.ms });
  for (const x of (s && s.saves) || []) add(x.t, 'save', `${x.added}/${x.of} saved${x.bytes ? `, ${(x.bytes / 1e6).toFixed(0)} MB downloaded` : ''}${x.storageFull ? ', storage full' : x.limitReached ? ', limit reached' : ''}`, { ms: x.ms, bad: x.added < x.of });
  for (const x of (s && s.compress) || []) if (x.changed) add(x.t, 'compress', `${x.changed} part(s) compressed, ${((x.freed || 0) / 1e6).toFixed(1)} MB freed${x.encoder ? ` (${x.encoder}, ${x.encoders} at once)` : ''}`, { ms: x.ms });
  for (const x of (s && s.auto) || []) add(x.t, 'run', x.ok ? `auto-save done: ${x.saved || 0}/${x.restorable || 0} saved` : `auto-save failed: ${x.error}`, { ms: lengthsOf(x).ms, bad: !x.ok });
  for (const c of (s && s.crashes) || []) add(c.t, 'crash', c.text, { bad: true });
  for (const l of traces) if (l.stage === 'tool') add(l.t, 'tool', l.text);
  for (const l of bg) if (l.stage === 'crash') add(l.t, 'crash', l.text, { bad: true });
  return out.sort((a, b) => a.t - b.t);
}

// ---- auto-save's decisions about one VOD
// Each look at the channels leaves one trace about every recent VOD ("VOD
// selection: 0 to save of 203"). On a VOD's page: what was decided about that
// VOD, the same decision several times in a row as one line.
export const isSelection = (l) => l.stage === 'auto-save' && /^VOD selection: /.test(l.text);
function decisionIn(l, selections, vodId) {
  // Stored apart for the last runs, a moment after the trace.
  const near = selections.filter((s) => Math.abs(s.at - l.t) < 5000).sort((a, b) => Math.abs(a.at - l.t) - Math.abs(b.at - l.t))[0];
  const own = near && near.decisions.find((x) => String(x.vodId) === vodId);
  if (own) return Object.assign({ run: near.run }, own);
  const d = l.data || {};
  if (d.decisions) { const x = d.decisions.find((y) => String(y.vodId) === vodId); return x && { why: x.decision, muted: x.mutedSecondsApi, live: x.live, endedAt: x.endedAt }; }
  // Too long for a trace: the start of its JSON.
  const from = d.truncated ? d.json.indexOf(`"vodId":"${vodId}"`) : -1;
  if (from < 0) return null;
  const m = /"decision":("(?:[^"\\]|\\.)*")/.exec(d.json.slice(from + 1).split('"vodId":')[0]);
  return m && { why: JSON.parse(m[1]) };
}
// (Not the hour or "2.1 h ago": they change each time.)
const sameWhy = (why) => why.replace(/[\d.]+ h ago/g, '').replace(/checked again at .*/, '');
export function decisionLines(d, vodId) {
  const out = [];
  if (!vodId) return out;
  for (const l of d.bg.filter(isSelection).sort((a, b) => a.t - b.t)) {
    const x = decisionIn(l, d.selections || [], String(vodId));
    if (!x) continue;
    const look = Object.assign({ at: new Date(l.t).toISOString() }, x), last = out[out.length - 1];
    if (last && last.key === sameWhy(x.why)) { last.looks.push(look); last.l = l; } else out.push({ key: sameWhy(x.why), first: l.t, looks: [look], l });
  }
  return out.map(({ first, looks, l }) => {
    const { why } = looks[looks.length - 1], n = looks.length;
    const what = /^to save/.test(why) ? 'chosen: ' : /^(done|no new|nothing muted)/.test(why) ? 'nothing to do: ' : 'not now: ';
    return Object.assign({}, l, { text: `${what}${why}`, since: n > 1 ? first : undefined, times: n, data: { decision: why, times: n, looks: looks.slice().reverse() } });
  });
}

// ---- runs
// Auto-save runs, oldest first, each with its VODs' phases, its real length
// and what happened in the gap before it.
export const sleepsOf = (d) => d.stats.flatMap((s) => s.sleeps || []).reduce(addSleep, []);
export function runsOf(d) {
  const sleeps = sleepsOf(d);
  let over = null; // when the runs before were over
  const byRun = new Map(), byTime = [];
  for (const s of d.stats) for (const a of s.auto) { const x = Object.assign({ vod: s.vod, channel: s.channel, title: s.title }, a); if (a.run) { if (!byRun.has(a.run)) byRun.set(a.run, []); byRun.get(a.run).push(x); } else byTime.push(x); }
  const real = d.runs.filter(isRun);
  return d.runs.map((r, i) => {
    const out = Object.assign({ isRun: isRun(r) }, r);
    const next = real.find((x) => x.at > r.at && !/^skipped/.test(x.result || ''));
    // Before 2.2.0's dev tools a VOD's traces didn't say which run they were in: by time.
    out.phases = (out.isRun ? (r.id ? byRun.get(r.id) || [] : /^saving/.test(r.result || '') ? byTime.filter((x) => x.start >= r.at && (!next || x.start < next.at)) : []) : []).sort((a, b) => a.start - b.start);
    // Compressed after the run (`after`): the VOD's first compression since.
    if (r.finishedAt) {
      const until = (r.compressedAt || r.finishedAt + 60 * 6e4) + 2000;
      for (const p of out.phases) {
        const c = p.ok && p.restorable && ((d.stats.find((s) => s.vod === p.vod) || {}).compress || []).find((x) => !x.run && x.t - x.ms - (x.asleep || 0) >= r.finishedAt - 2000 && x.t <= until);
        if (c) p.after = { start: c.t - c.ms - (c.asleep || 0), end: c.t, ms: c.ms, changed: c.changed, freed: c.freed || 0 };
      }
    }
    const ends = [r.compressedAt, r.finishedAt, ...out.phases.map((p) => Math.max(p.t, p.after ? p.after.end : 0))].filter(Boolean);
    out.compression = compressOf(r, d.now);
    if (out.compression && out.compression.ms) out.compression.ms -= asleepMs(sleeps, r.finishedAt, r.compressedAt); // (how it ended goes by the clock, as the page does)
    if (r.ms) out.choseMs = r.ms - asleepMs(sleeps, r.at, r.at + r.ms);
    out.end = ends.length ? Math.max(...ends) : r.at + (r.ms || 0);
    out.sleeps = sleepsIn(sleeps, r.at, out.end);
    out.asleep = asleepMs(sleeps, r.at, out.end);
    if (out.isRun) {
      // From the runs themselves: what was noted (`gap`) left out, before
      // 2.2.1, those started by end-watch.js. The first run has only that.
      if (over !== null) out.gap = Math.max(0, r.at - over);
      over = Math.max(over || 0, out.end, r.closedAt || 0);
      if (out.gap > GAP_MS) {
        out.inGap = d.runs.slice(0, i).filter((x) => !isRun(x) && x.at > r.at - out.gap);
        out.gapAsleep = asleepMs(sleeps, r.at - out.gap, r.at);
      }
    }
    out.selection = ((d.selections || []).find((x) => x.run && x.run === r.id) || {}).decisions;
    return out;
  });
}

// ---- channels
export const KEEPS = { none: 'Never seen there', short: 'Goes fast', long: 'Stays for days', '': 'Not known yet' };
const LATE_HOURS = 36; // src/background/channel-vods.js LATE_AFTER_HOURS
export function keepsOf(looks) {
  const late = looks.filter((x) => x[0] > LATE_HOURS).pop();
  if (late && late[1]) return 'long';
  if (!looks.some((x) => !x[1])) return '';
  return looks.some((x) => x[1]) ? 'short' : 'none';
}
// One row per channel with a VOD or a remembered look, most at risk first.
export function channels(d) {
  const by = new Map();
  const at = (login) => { const k = String(login).toLowerCase(); if (!by.has(k)) by.set(k, { login: k, name: k, looks: [], vods: 0, muted: 0, saved: 0, lost: 0, goneFirst: 0, gone: 0, bytes: 0, last: 0 }); return by.get(k); };
  const known = (d.autoState && d.autoState.channels) || {};
  for (const [login, c] of Object.entries(known)) if (c.lasting && c.lasting.length) { const x = at(login); x.looks = c.lasting.map(([h, there]) => ({ hours: h, there: !!there })); }
  for (const v of vodList(d)) {
    if (!v.channel || !(v.key || v.rec)) continue;
    const c = at(v.channel);
    c.vods++;
    c.muted += v.muted;
    c.saved += v.savedParts;
    c.lost += v.lost;
    c.goneFirst += v.goneFirst;
    if (v.result === 'gone') c.gone++;
    c.bytes += v.stat ? v.stat.bytes : 0;
    c.last = Math.max(c.last, v.last);
    for (const x of v.checks) if (x.endedAt && x.at > x.endedAt && x.muted) (c.checks || (c.checks = [])).push({ hours: Math.round((x.at - x.endedAt) / 36e4) / 10, left: x.restorable, of: x.muted });
    for (const x of v.checks.length || !v.stat ? [] : v.stat.checks) if (v.endedAt && x.t > v.endedAt && x.muted) (c.checks || (c.checks = [])).push({ hours: Math.round((x.t - v.endedAt) / 36e4) / 10, left: x.restorable, of: x.muted });
  }
  const RISK = { none: 3, short: 2, '': 1, long: 0 };
  return [...by.values()].map((c) => {
    c.checks = (c.checks || []).sort((a, b) => a.hours - b.hours);
    c.keeps = keepsOf(c.looks.length ? c.looks.map((l) => [l.hours, l.there]) : c.checks.map((x) => [x.hours, x.left > 0]));
    c.name = (known[c.login] && known[c.login].name) || c.name;
    c.risk = RISK[c.keeps] * 1000 + (c.lost > 0 ? 500 : 0) + Math.min(400, c.lost + c.gone * 10);
    return c;
  }).sort((a, b) => b.risk - a.risk || b.last - a.last);
}
