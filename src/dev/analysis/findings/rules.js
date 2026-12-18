// Dev version. Pure: what is wrong, from the dev log's summaries. The same
// for the live log and an opened export, so every rule can be tested.
import { allGone, percentile, requestsOf } from '../aggregate.js';
import { secondCopy, twitchsOwn } from '../contexts.js';
import { regressions } from '../failures.js';
import { NEVER_TITLE } from '../never.js';
import { ssaiBad } from '../signals.js';
import { asleepMs } from '../sleep.js';
import { clockOf, plural, span } from './words.js';
import { compressOf, GAP_MS, runsOf, sleepsOf } from './runs.js';
import { vodList } from './vods.js';

// d: { now, vods (saved list, with dev.checks), stats (dev/analysis/aggregate.js, one
// per VOD), runs (storage.local devRuns), bg (the background's lines),
// tools (what the Dev page's tools found) }

const HUNG_RUN_MS = 2 * 36e5;
/**
 * Every rule: { id, title, what it means, find(d) -> [{ level, at, vod,
 * text, filter }] }. level 3: serious, 2: worth a look, 1: good to know.
 * `filter` finds its rows in the Trace tab (dev/analysis/signals.js matcher).
 */
export const RULES = [
  {
    id: 'crash',
    title: 'The extension crashed',
    about: "An uncaught error in the extension's own code.",
    find: (d) => {
      const all = d.stats
        .flatMap((s) => s.crashes.map((c) => Object.assign({ vod: s.vod }, c)))
        .concat(
          d.bg
            .filter((l) => l.stage === 'crash')
            .map((l) => ({
              t: l.t,
              where: l.where,
              text: l.text,
              file: l.data && l.data.file,
              line: l.data && l.data.line,
              background: true,
            })),
        );
      const by = new Map();
      for (const c of all) {
        const k = c.text;
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(c);
      }
      return [...by.values()].map((list) => {
        const c = list.sort((a, b) => b.t - a.t)[0];
        return {
          level: 3,
          at: c.t,
          vod: c.vod,
          text: `${c.text}${list.length > 1 ? ` (${list.length} times)` : ''}, in the ${c.where}`,
          filter: { stages: ['crash'] },
        };
      });
    },
  },
  {
    id: 'player-error',
    title: 'The player stopped with an error',
    about:
      'Twitch shows "Error #3000" or the like. "As it is": the file is Twitch\'s own, untouched. "Spliced": the extension put sound into it.',
    find: (d) =>
      d.stats
        .filter((s) => (s.playerErrors || []).length)
        .map((s) => {
          const x = s.playerErrors[s.playerErrors.length - 1],
            n = s.playerErrors.length;
          return {
            level: 3,
            at: x.t,
            vod: s.vod,
            count: n,
            text: `${n > 1 ? `${n} times, last ` : ''}at ${clockOf(x.atSec)}${x.seg == null ? '' : `, part ${x.seg}`} (${x.how}): ${x.message}`,
            filter: { vod: s.vod, stages: ['play'], words: 'the player stopped' },
          };
        }),
  },
  {
    id: 'hang',
    title: 'A request hung',
    about: 'No answer for over 30 s. Since 2.2.0 a silent connection is dropped after 30 s and asked again.',
    find: (d) =>
      d.stats
        .filter((s) => s.slow.length)
        .map((s) => {
          const worst = s.slow.reduce((a, b) => (b.ms > a.ms ? b : a));
          return {
            level: worst.ms > 3 * 6e4 ? 3 : 2,
            at: s.slow[s.slow.length - 1].t,
            vod: s.vod,
            count: s.slow.length,
            text: `${plural(s.slow.length, 'request')} got no answer for up to ${span(worst.ms)}`,
            filter: { vod: s.vod, stages: ['request'], minMs: 30000 },
          };
        }),
  },
  {
    id: 'lost',
    title: 'Sound lost',
    about: 'Restorable at one check, deleted by Twitch at the next, and not saved.',
    find: (d) =>
      d.vods.flatMap((v) =>
        ((v.dev && v.dev.checks) || [])
          .filter((c) => c.lost > 0)
          .map((c) => ({
            level: 3,
            at: c.at,
            vod: v.vod,
            count: c.lost,
            text: `${plural(c.lost, 'part')} deleted by Twitch before being saved${c.gap ? `, in the ${span(c.gap)} since the check before` : ''}`,
            filter: { vod: v.vod, stages: ['check'], words: 'deleted' },
          })),
      ),
  },
  {
    id: 'gone-first',
    title: 'Sound gone before the first check',
    about: 'Twitch had already deleted it when auto-save (or you) first looked: nothing could save it any more.',
    find: (d) => {
      const all = vodList(d),
        list = all.filter((v) => v.goneFirst),
        sum = (k) => all.reduce((n, v) => n + v[k], 0),
        n = sum('goneFirst'),
        of = sum('muted');
      return n
        ? [
            {
              level: n >= of / 10 ? 2 : 1,
              at: Math.max(...list.map((v) => v.last)),
              count: n,
              text: `${n.toLocaleString('en')} of ${of.toLocaleString('en')} muted parts, in ${plural(list.length, 'VOD')}`,
              tab: 'channels',
            },
          ]
        : [];
    },
  },
  {
    id: 'not-saved',
    title: 'A part could not be saved',
    about: 'Restorable, but no quality could be downloaded.',
    find: (d) =>
      d.stats
        .filter((s) => s.notSaved)
        .map((s) => ({
          level: 2,
          at: s.last,
          vod: s.vod,
          count: s.notSaved,
          text: `${plural(s.notSaved, 'time')}, a restorable part could not be downloaded in any quality`,
          filter: { vod: s.vod, stages: ['save'], words: 'no quality' },
        })),
  },
  {
    id: 'storage-full',
    title: 'Storage full',
    about: "Saving stopped: your storage limit, or the browser's.",
    find: (d) =>
      d.stats.flatMap((s) =>
        s.saves
          .filter((x) => x.storageFull || x.limitReached)
          .slice(-1)
          .map((x) => ({
            level: x.storageFull ? 3 : 2,
            at: x.t,
            vod: s.vod,
            text: x.storageFull ? 'the browser had no room left' : 'the storage limit of the settings was reached',
            filter: { vod: s.vod, stages: ['save'] },
          })),
      ),
  },
  {
    id: 'never',
    title: 'Something that must never happen',
    about: 'A rule that always holds was broken: a bug, whatever the rest says.',
    find: (d) =>
      d.stats.flatMap((s) => {
        const by = new Map();
        for (const b of s.broken || []) {
          if (!by.has(b.id)) by.set(b.id, []);
          by.get(b.id).push(b);
        }
        return [...by].map(([id, l]) => {
          const x = l[l.length - 1];
          return {
            level: 3,
            at: x.t,
            vod: s.vod || undefined,
            count: l.length,
            text: `${NEVER_TITLE[id]}${x.seg === undefined ? '' : `, part ${x.seg}`}: ${x.text}`,
            filter: { vod: s.vod, stages: [x.stage], since: x.t - 10000, until: x.t + 10000 },
          };
        });
      }),
  },
  {
    id: 'twitch-changed',
    title: 'Twitch answered something new',
    about:
      'A tag, a quality, a file name or a missing field this version has never seen. Looked at in each playlist, names only.',
    find: (d) => {
      const by = new Map();
      for (const s of d.stats)
        for (const x of s.strange || []) {
          const y = by.get(x.what) || { n: 0, t: 0 };
          y.n++;
          if (x.t > y.t) Object.assign(y, { t: x.t, vod: s.vod });
          by.set(x.what, y);
        }
      return [...by].map(([what, y]) => ({
        level: /^missing|shape/.test(what) ? 3 : 2,
        at: y.t,
        count: y.n,
        text: `${what}, in ${plural(y.n, 'VOD')}`,
        filter: { vod: y.vod, stages: ['answer'] },
      }));
    },
  },
  {
    id: 'vod-ssai',
    title: 'Twitch VOD SSAI',
    about:
      'Twitch VOD SSAI (/v1/vod/ tokenized playlists) hides -muted segment names. The extension switches back to the direct VOD playlist; any fallback or unbypassed playlist means muted parts stay muted.',
    find: (d) => {
      const all = d.stats.flatMap((s) => s.ssai || []);
      if (!all.length) return [];
      const switched = all.filter((x) => x.outcome === 'switched');
      const bad = all.filter(ssaiBad);
      const clean = all.filter((x) => x.outcome === 'clean');
      const degraded = switched.filter(
        (x) =>
          (x.maxRes && x.retryMaxRes && x.maxRes !== x.retryMaxRes) ||
          (x.maxBitrate && x.retryMaxBitrate && x.retryMaxBitrate < x.maxBitrate),
      );
      const out = [];
      if (bad.length) {
        const last = bad.reduce((a, b) => (b.t > a.t ? b : a));
        const unbypassed = bad.filter((x) => x.outcome === 'unbypassed').length;
        const fallback = bad.filter((x) => x.outcome === 'fallback').length;
        out.push({
          level: 3,
          at: last.t,
          count: bad.length,
          text: [
            unbypassed && `${plural(unbypassed, 'unbypassed /v1/vod/ playlist')}`,
            fallback && `${plural(fallback, 'bypass retry')} failed`,
          ]
            .filter(Boolean)
            .join(', '),
          tab: 'ssai',
        });
      }
      if (degraded.length) {
        const last = degraded.reduce((a, b) => (b.t > a.t ? b : a));
        out.push({
          level: 2,
          at: last.t,
          count: degraded.length,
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
        const hitRate =
          clean.length + gqlN ? ` · ${Math.round((100 * gqlN) / (clean.length + gqlN))}% SSAI rollout rate` : '';
        out.push({
          level: 1,
          at: last.t,
          count: switched.length,
          text: `bypassed ${plural(switched.length, 'time')} (${[gqlN && `${gqlN} GQL`, masterN && `${masterN} master fallback`].filter(Boolean).join(', ')})${avg !== null ? `, avg ${span(avg)}` : ''}${hitRate}`,
          tab: 'ssai',
        });
      }
      return out;
    },
  },
  {
    id: 'worse',
    title: 'Worse than the version before',
    about:
      'A rate of the Speed tab went up by over 30% with the newest version, over enough requests or parts to count on.',
    find: (d) =>
      regressions(d).map((x) => ({
        level: x.mix ? 1 : 2,
        at: d.now,
        text: `${x.label}: ${Math.round((x.by - 1) * 100)}% more than in ${x.from}${x.mix ? `, but ${Math.round(x.mix.is * 100)}% of its saved parts came from a video file, against ${Math.round(x.mix.was * 100)}% before: other VODs, not a slower version` : ''}`,
        tab: 'speed',
      })),
  },
  {
    id: 'auto-failed',
    title: 'Auto-save failed on a VOD',
    about: 'The run gave up on it; a later run tries again.',
    find: (d) =>
      d.stats.flatMap((s) => {
        const bad = s.auto.filter((a) => !a.ok);
        return bad.length
          ? [
              {
                level: 2,
                at: bad[bad.length - 1].t,
                vod: s.vod,
                count: bad.length,
                text: `${plural(bad.length, 'time')}: ${bad[bad.length - 1].error || 'no reason given'}`,
                filter: { vod: s.vod, stages: ['auto-save'] },
              },
            ]
          : [];
      }),
  },
  {
    id: 'gap',
    title: 'No auto-save for a while',
    about: 'Nothing ran for over 50 min: the computer was asleep or off, or the browser closed.',
    find: (d) =>
      runsOf(d)
        .filter((r) => r.isRun && r.gap > GAP_MS)
        .map((r) => ({
          level: r.gap - (r.gapAsleep || 0) > 6 * 36e5 ? 2 : 1,
          at: r.at,
          text: `nothing ran for ${span(r.gap)}${r.gapAsleep ? `, ${span(r.gapAsleep)} of it asleep` : ''}`,
          tab: 'runs',
        })),
  },
  {
    id: 'skipped-run',
    title: 'A run was skipped',
    about: "The one before wasn't over.",
    find: (d) => {
      const list = d.runs.filter((r) => /^skipped/.test(r.result || ''));
      return list.length
        ? [
            {
              level: 1,
              at: list[list.length - 1].at,
              count: list.length,
              text: `${plural(list.length, 'run')} skipped because the previous one was still going`,
              tab: 'runs',
            },
          ]
        : [];
    },
  },
  {
    id: 'stuck-run',
    title: 'A run never finished',
    about: 'VODs were sent to a Twitch tab, which never said it was done.',
    find: (d) =>
      d.runs
        .filter(
          (r) =>
            r.work &&
            r.work.length &&
            !r.finishedAt &&
            (r.closedAt || d.now - r.at - asleepMs(sleepsOf(d), r.at, d.now) > HUNG_RUN_MS),
        )
        .map((r) => ({
          level: 2,
          at: r.at,
          text: `${plural(r.work.length, 'VOD')} sent, ${(r.vods || []).length} done, then ${r.closedAt ? 'the Twitch tab was closed' : 'silence'}`,
          tab: 'runs',
        })),
  },
  {
    id: 'compress-timeout',
    title: 'Compression never answered',
    about: 'The page stopped waiting after 30 min. What was saved is safe, only bigger than it should be.',
    find: (d) => {
      const list = d.runs.filter((r) => {
        const c = compressOf(r, d.now);
        return c && c.kind === 'timeout';
      });
      return list.length
        ? [
            {
              level: 3,
              at: list[list.length - 1].at,
              count: list.length,
              text: `after ${plural(list.length, 'run')}, compressing gave no answer for 30 min`,
              tab: 'compression',
            },
          ]
        : [];
    },
  },
  {
    id: 'compress-stall',
    title: 'Compression stood still',
    about: 'The same part, at the same step, for over a minute. A part takes well under a second.',
    find: (d) => stuckIn(d, (x) => !x.what, ['compress']),
  },
  {
    id: 'stuck',
    title: 'Something else stood still',
    about: 'A check, a save, a storage call or a lock with nothing new for over a minute, the computer awake.',
    find: (d) => stuckIn(d, (x) => x.what, ['check', 'save', 'storage']),
  },
  {
    id: 'unanswered',
    title: 'A message got no good answer',
    about:
      "The extension's parts ask each other: no reply, one that came late, or an error. After 20 s the storage is taken for unavailable.",
    find: (d) => {
      const list = d.stats.flatMap((s) => s.messages || []),
        by = {};
      for (const m of list) {
        const k = `${m.from} → ${m.to}, ${m.what}`;
        (by[k] || (by[k] = [])).push(m);
      }
      return Object.entries(by).map(([k, l]) => ({
        level: l.some((m) => m.outcome === 'none') ? 2 : 1,
        at: Math.max(...l.map((m) => m.t)),
        count: l.length,
        text: `${k}: ${['none', 'late', 'error']
          .map((o) => [
            l.filter((m) => m.outcome === o).length,
            { none: 'without an answer', late: 'late', error: 'failed' }[o],
          ])
          .filter(([n]) => n)
          .map((x) => x.join(' '))
          .join(', ')}`,
        filter: { stages: ['message'], words: l[0].what },
      }));
    },
  },
  {
    id: 'conflict',
    title: 'Another script replaces the same things',
    about:
      'Another extension, or Twitch, also replaced "fetch" or "Worker". Often harmless; worth knowing when a VOD stays muted or the player breaks.',
    find: (d) => {
      const by = new Map();
      for (const s of d.stats) for (const c of s.conflicts || []) if (!twitchsOwn(c)) by.set(`${c.what} ${c.when}`, c);
      return [...by.values()].map((c) => ({
        level: c.when === 'after' || secondCopy(c) ? 2 : 1,
        at: c.t,
        text: secondCopy(c)
          ? `a second copy of VOD Unmuter runs in the same page: turn off the other install (${c.where})`
          : `${c.what}, ${c.when} this extension (${c.where})`,
        filter: { stages: ['conflict'] },
      }));
    },
  },
  {
    id: 'sound-sample',
    title: 'Saved sound failed its test',
    about: 'A few parts picked at random are decoded after each compression.',
    find: (d) =>
      d.stats.flatMap((s) => {
        const bad = (s.sounds || []).filter((x) => x.unreadable.length || x.silent.length || x.gaps.length),
          x = bad[bad.length - 1];
        return x
          ? [
              {
                level: x.unreadable.length ? 3 : 2,
                at: x.t,
                vod: s.vod,
                count: bad.length,
                text: [
                  ["can't be decoded", x.unreadable],
                  ['silent', x.silent],
                  ['not following the part before', x.gaps.map((g) => g.num)],
                ]
                  .filter(([, l]) => l.length)
                  .map(([t, l]) => `part ${l.join(', ')} ${t}`)
                  .join('; '),
                filter: { vod: s.vod, stages: ['sound'] },
              },
            ]
          : [];
      }),
  },
  {
    id: 'encoder-restart',
    title: 'The encoder was started again',
    about:
      'It stopped answering for 30 s, or crashed. The part is encoded again; after three failures in a row compressing waits for the next run.',
    find: (d) =>
      d.stats
        .filter((s) => (s.restarts || []).length)
        .map((s) => {
          const n = (k) => s.restarts.filter((x) => x.kind === k).length,
            failed = n('failed'),
            gaveUp = n('gaveUp');
          return {
            level: gaveUp ? 2 : 1,
            at: s.restarts[s.restarts.length - 1].t,
            vod: s.vod || undefined,
            count: s.restarts.length,
            text: [
              `${plural(n('restart'), 'time')}`,
              failed && `${plural(failed, 'part')} left lossless`,
              gaveUp && `given up ${plural(gaveUp, 'time')}`,
            ]
              .filter(Boolean)
              .join(', '),
            tab: 'compression',
          };
        }),
  },
  {
    id: 'compress-failed',
    title: 'Some parts could not be compressed',
    about: 'They stay as they were downloaded: they play, but take more room.',
    find: (d) =>
      d.stats.flatMap((s) => {
        const x = s.compress[s.compress.length - 1];
        return x && (x.failed || x.quota)
          ? [
              {
                level: 2,
                at: x.t,
                vod: s.vod,
                count: x.failed,
                text: x.quota ? 'the browser had no room left to write them' : plural(x.failed, 'part'),
                filter: { vod: s.vod, stages: ['compress'] },
              },
            ]
          : [];
      }),
  },
  {
    id: 'late-alarm',
    title: 'The browser rang late',
    about:
      "An alarm came long after its time. The sleep a Twitch tab saw is taken off, but with no Twitch tab open the computer's sleep isn't seen, and Firefox stops an alarm's countdown while the computer sleeps: then it is most often sleep too.",
    find: (d) => {
      const sleeps = sleepsOf(d);
      const late = Object.entries((d.life && d.life.alarms) || {})
        .flatMap(([name, a]) =>
          (a.late || []).map((x) => Object.assign({ name }, x, { ms: x.ms - asleepMs(sleeps, x.at - x.ms, x.at) })),
        )
        .filter((x) => x.ms > 5 * 6e4)
        .sort((a, b) => a.at - b.at);
      const worst = late.reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0 });
      return late.length
        ? [
            {
              level: 1,
              at: late[late.length - 1].at,
              count: late.length,
              text: `${plural(late.length, 'time')}, up to ${span(worst.ms)} (${worst.name})${/Firefox\//.test(d.userAgent || '') ? ': in Firefox, most likely sleep no Twitch tab saw' : ''}`,
              tab: 'state',
            },
          ]
        : [];
    },
  },
  {
    id: 'twitch-busy',
    title: 'Twitch was busy',
    about: 'Answers 429 or 5xx: the extension slows down and asks again.',
    find: (d) =>
      d.stats
        .filter((s) => s.busy)
        .map((s) => ({
          level: s.busy > 20 ? 2 : 1,
          at: s.last,
          vod: s.vod,
          count: s.busy,
          text: `${plural(s.busy, 'busy answer')}`,
          filter: { vod: s.vod, stages: ['request'], status: 'bad' },
        })),
  },
  {
    id: 'network',
    title: 'Network errors',
    about: 'The connection failed, or an answer broke off.',
    find: (d) =>
      d.stats
        .filter((s) => s.netErrors)
        .map((s) => ({
          level: s.netErrors > 10 ? 2 : 1,
          at: s.last,
          vod: s.vod,
          count: s.netErrors,
          text: `${plural(s.netErrors, 'request')} failed`,
          filter: { vod: s.vod, stages: ['request'], status: 'error' },
        })),
  },
  {
    id: 'unknown',
    title: 'A check got no verdict',
    about: 'Twitch gave no usable answer for a file after several tries.',
    find: (d) =>
      d.stats
        .filter((s) => s.unknown)
        .map((s) => ({
          level: 1,
          at: s.last,
          vod: s.vod,
          count: s.unknown,
          text: `${plural(s.unknown, 'file')} never answered`,
          filter: { vod: s.vod, stages: ['request'], words: 'no answer after' },
        })),
  },
  {
    id: 'twice',
    title: 'Downloaded twice',
    about: 'The same part, downloaded more than once to save it.',
    find: (d) =>
      d.stats
        .map((s) => [s, Object.values(s.downloads).filter((n) => n > 1).length])
        .filter(([, n]) => n)
        .map(([s, n]) => ({
          level: 1,
          at: s.last,
          vod: s.vod,
          count: n,
          text: `${plural(n, 'part')} downloaded more than once to save ${n === 1 ? 'it' : 'them'}`,
          filter: { vod: s.vod, stages: ['request'], kind: 'save', status: '200' },
        })),
  },
  {
    id: 'despite-audio',
    title: 'A big file instead of the small one',
    about: 'Twitch still had the small audio-only file, but a bigger one was downloaded.',
    find: (d) =>
      d.stats
        .filter((s) => s.despiteAudio)
        .map((s) => ({
          level: 1,
          at: s.last,
          vod: s.vod,
          count: s.despiteAudio,
          text: `${plural(s.despiteAudio, 'part')} saved from a bigger file although audio-only existed`,
          filter: { vod: s.vod, stages: ['save'], words: '"audioOnly":"exists"' },
        })),
  },
  {
    id: 'all-gone',
    title: 'Nothing left on Twitch',
    about: 'Every file asked for was already deleted. Normal for older VODs.',
    find: (d) => {
      const list = d.stats.filter((s) => s.vod && allGone(s)).sort((a, b) => b.last - a.last);
      return list.length
        ? [
            {
              level: 1,
              at: list[0].last,
              count: list.length,
              requests: list.reduce((n, s) => n + requestsOf(s), 0),
              text: `${plural(list.length, 'VOD')}: every file was already deleted (${list.reduce((n, s) => n + requestsOf(s), 0).toLocaleString('en')} requests to find out)`,
              tab: 'vods',
              result: 'gone',
            },
          ]
        : [];
    },
  },
  {
    id: 'room',
    title: 'Saving waited for room',
    about: 'At most 45 MB is downloaded at once, to keep memory low.',
    find: (d) => {
      const list = d.stats.filter((s) => s.gate.max > 5000);
      return list.map((s) => ({
        level: 1,
        at: s.last,
        vod: s.vod,
        count: s.gate.n,
        text: `${plural(s.gate.n, 'download')} waited, up to ${span(s.gate.max)}`,
        filter: { vod: s.vod, stages: ['limit'], words: 'waited' },
      }));
    },
  },
  {
    id: 'sound',
    title: 'Saved sound with a problem',
    about: 'From the last sound check of each VOD.',
    find: (d) => {
      const last = new Map();
      for (const t of d.tools) if (t.tool === 'sound check' && t.result && !t.error) last.set(t.vod, t);
      return [...last.values()]
        .filter((t) => soundProblems(t.result).length)
        .map((t) => ({
          level: t.result.unreadable.length ? 3 : 2,
          at: t.at,
          vod: t.vod,
          text: soundProblems(t.result).join(', '),
          tab: 'vod',
        }));
    },
  },
  {
    id: 'storage',
    title: 'Saved audio storage has a problem',
    about: 'From the last storage check.',
    find: (d) => {
      const t = d.tools.filter((x) => x.tool === 'storage check' && x.result).pop();
      return t
        ? t.result.problems.map((p) => ({
            level: /can't be/.test(p.kind || p) ? 3 : 2,
            at: t.at,
            count: p.count,
            text: p.kind ? `${p.count} ${p.kind}` : String(p),
            tab: 'storage',
          }))
        : [];
    },
  },
  {
    id: 'faults',
    title: 'Failure switches were on',
    about: "Failures made up from the Tools tab. They aren't counted as problems above.",
    find: (d) => {
      const n = d.stats.reduce((a, s) => a + s.faults, 0);
      const last = Math.max(0, ...d.stats.filter((s) => s.faults).map((s) => s.last));
      return n
        ? [{ level: 1, at: last, count: n, text: `${plural(n, 'failure')} made up`, filter: { stages: ['fault'] } }]
        : [];
    },
  },
];
/** The VODs whose steps stalled in `stages`. */
function stuckIn(d, want, stages) {
  return d.stats
    .map((s) => [s, (s.stalls || []).filter(want)])
    .filter(([, l]) => l.length)
    .map(([s, l]) => {
      const x = l.reduce((a, b) => (b.ms > a.ms ? b : a));
      return {
        level: x.ms >= 5 * 6e4 ? 3 : 2,
        at: l[l.length - 1].t,
        vod: s.vod || undefined,
        count: l.length,
        text: `${x.num == null ? '' : `part ${x.num}, `}${x.step}: ${span(x.ms)} or more`,
        filter: { vod: s.vod || undefined, stages, words: 'stalled' },
      };
    });
}
/**
 * What a sound check found wrong. Holes at the joins only count when they
 * are clearly more common there than in the middle of the parts.
 */
export function soundProblems(r) {
  const out = [];
  if (r.unreadable.length) out.push(`${plural(r.unreadable.length, 'part')} can't be decoded`);
  if (r.gaps.length) out.push(`${plural(r.gaps.length, 'join')} with missing or repeated time`);
  const usual = r.elsewhere.tested ? r.elsewhere.holes / r.elsewhere.tested : 0;
  if (r.holes.length > 1 && r.holes.length / Math.max(1, r.joins) > 3 * usual + 0.02)
    out.push(`a short silence at ${plural(r.holes.length, 'join')} of ${r.joins}`);
  return out;
}
/** Every problem, worst first, then newest: [{ rule, title, about, level, … }]. */
export function findings(d) {
  const out = [];
  for (const r of RULES) {
    try {
      for (const f of r.find(d)) out.push(Object.assign({ rule: r.id, title: r.title, about: r.about }, f));
    } catch (e) {
      out.push({
        rule: r.id,
        title: r.title,
        about: r.about,
        level: 1,
        at: 0,
        text: `this rule could not run on this log: ${e.message}`,
      });
    }
  }
  return out.sort((a, b) => b.level - a.level || b.at - a.at);
}
/** Adds the counts of `from` into `into`. */
const addUp = (into, from) => {
  for (const [k, n] of Object.entries(from || {})) into[k] = (into[k] || 0) + n;
  return into;
};
/** Every VOD's statistics added up. */
export function totals(d) {
  const t = {
    requests: 0,
    bytes: 0,
    bytesBy: {},
    kinds: {},
    hist: {},
    handed: 0,
    lines: 0,
    vods: 0,
    savedFrom: {},
    versions: {},
    play: { total: 0, how: {} },
    downloadsAgain: 0,
    stages: {},
  };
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
  t.msBy = Object.fromEntries(
    Object.entries(t.hist).map(([k, h]) => [k, { median: percentile(h, 0.5), slow: percentile(h, 0.95) }]),
  );
  t.saved = {
    vods: d.vods.filter((v) => v.segments > 0).length,
    parts: d.vods.reduce((n, v) => n + (v.segments || 0), 0),
    bytes: d.vods.reduce((n, v) => n + (v.bytes || 0), 0),
  };
  const vods = vodList(d),
    sum = (k) => vods.reduce((n, v) => n + v[k], 0);
  t.sound = { muted: sum('muted'), goneFirst: sum('goneFirst'), lost: sum('lost') };
  return t;
}
