// Dev page, and tools/read-export.mjs: what the live log and an opened
// export share. Nothing here needs the browser.
import { matcher } from '../../../dev/analysis/signals.js';
import { foldAll } from '../../../dev/analysis/aggregate.js';
import { markSleep, withoutSleep } from '../../../dev/analysis/awake.js';
import { sleepsOf } from '../../../dev/analysis/findings/runs.js';

/**
 * The background's lines that match. Its traces know a VOD by its Twitch id,
 * the page's by its folder: both are looked for.
 */
export function bgLines(d, f) {
  const { vodExact, ...rest } = f;
  const v = vodExact && d.vodByKey && d.vodByKey.get(vodExact);
  const ids = [vodExact, v && v.vodId].filter(Boolean);
  const match = matcher(rest);
  return d.bg
    .concat(d.answers || [])
    .filter((l) => match(l) && (!vodExact || ids.some((id) => JSON.stringify(l.data || l.text).includes(id))));
}
/** Sorts lines newest first. */
export const newest = (a, b) => b.t - a.t || (b.id || 0) - (a.id || 0);

/**
 * New summaries, with the sleep taken out of their times. Those as stored are
 * kept: a sleep is often noted after what it slowed down.
 */
export function setStats(d, stats) {
  const by = new Map((d.stored || []).concat(stats).map((s) => [s.vod, s]));
  d.stored = [...by.values()];
  d.stats = withoutSleep(d.stored);
}

/**
 * An opened export (dev-import.js): everything is in memory (each line has
 * its own answer text).
 */
export function fromParts(x) {
  const lines = x.allLines;
  const d = Object.assign(
    {
      live: false,
      page: true,
      dev: true,
      error: '',
      tools: [],
      selections: [],
      muteWatch: {},
      autoState: {},
      settings: null,
      requests: {},
      life: {},
      history: {},
      watched: {},
      archive: {},
      space: [],
      awake: [],
      snapshots: [],
      lastExport: null,
      liveState: null,
    },
    x,
    {
      lines: lines.filter((l) => l.level !== 'trace'),
      stats: withoutSleep([...foldAll(lines).values()]),
    },
  );
  const traces = markSleep(
    lines.filter((l) => l.level === 'trace'),
    sleepsOf(d),
  ).sort(newest);
  d.query = async (f) => {
    const limit = f.limit || 5000,
      match = matcher(f),
      out = [];
    for (const l of traces) {
      if (match(l)) out.push(l);
      if (out.length > limit) break;
    }
    return {
      lines: bgLines(d, Object.assign({ traces: true }, f))
        .concat(out.slice(0, limit))
        .sort(newest)
        .slice(0, limit),
      more: out.length > limit,
      error: '',
    };
  };
  d.traces = traces;
  d.answerTexts = async () => ({});
  return d;
}
