// What an export is made of, read from the live log (dev-data.js) or taken
// from an opened one. Whatever can't be read is named in `missing`, and the
// rest is exported. Used by the Dev page and the background.
import { exportFiles } from './export.js';
import { anonymize } from '../../../dev/analysis/anonymize.js';
import { sliceOf } from '../../../dev/analysis/slice.js';

// what: { from, to (ms), vods (folders), runs, title } cuts it; note; safe
// (made-up names); sounds ({ name: bytes }); notes; known.

const PAGE = 10000;
/** As many as the persistent log keeps (dev/collect/store-worker/dev-db.js) */
const MOST = 200000;
/** Does nothing (no progress to show). */
const yes = () => {};

/**
 * Every trace, a page at a time (newest first, each page read before the
 * oldest of the previous), so no message carries all of them.
 * `readPage(beforeId, limit)` gives an array. A page that fails is asked for
 * once more; then the older ones are missing.
 */
export async function allTraces(readPage, progress = yes, missing = []) {
  const pages = [];
  for (let beforeId = 0, n = 0; n < MOST;) {
    let lines = null,
      why = '';
    for (let i = 0; i < 2 && !lines; i++)
      try {
        lines = await readPage(beforeId, PAGE);
        if (!Array.isArray(lines)) {
          lines = null;
          why = "the Twitch tab didn't answer";
        }
      } catch (e) {
        why = e.message;
      }
    if (!lines) {
      missing.push({ what: n ? `Traces older than ${new Date(pages[0][0].t).toISOString()}` : 'Every trace', why });
      break;
    }
    pages.unshift(lines);
    n += lines.length;
    progress(n);
    if (lines.length < PAGE || !lines[0].id) break;
    beforeId = lines[0].id;
  }
  return pages.flat();
}

/** read: { page(beforeId, limit), answers(ids), parts(vod), state() } */
export async function gather(d, read, say = yes) {
  const missing = [],
    out = { missing, answers: {}, parts: {}, traces: [], liveState: null };
  if (!d.page)
    missing.push({ what: "The Twitch page's part (log, traces, saved VODs)", why: d.error || 'no Twitch tab' });
  else {
    say('Reading…');
    out.traces = await allTraces(read.page, (n) => say(`Reading… ${n.toLocaleString('en')}`), missing);
    say("Twitch's answers…");
    const ids = [
      ...new Set(out.traces.filter((l) => l.stage === 'answer' && l.data && l.data.answer).map((l) => l.data.answer)),
    ];
    let lost = 0,
      why = '';
    for (let i = 0; i < ids.length; i += 10)
      try {
        Object.assign(out.answers, await read.answers(ids.slice(i, i + 10)));
      } catch (e) {
        lost += Math.min(10, ids.length - i);
        why = e.message;
      }
    if (lost) missing.push({ what: `${lost} of ${ids.length} of Twitch's answers`, why });
    const saved = d.vods.filter((v) => v.segments > 0);
    for (const [i, v] of saved.entries()) {
      say(`Saved parts… ${i + 1}/${saved.length}`);
      try {
        out.parts[v.vod] = await read.parts(v.vod);
      } catch (e) {
        missing.push({
          what: `How the ${v.segments} saved parts of ${v.channel || 'a VOD'} ${v.vodId || v.vod} are stored`,
          why: e.message,
        });
      }
    }
  }
  say('What runs now…');
  try {
    out.liveState = await read.state();
  } catch (e) {
    missing.push({ what: 'What was running', why: e.message });
  }
  return out;
}

const FIELDS = [
  'now',
  'version',
  'userAgent',
  'runs',
  'muteWatch',
  'selections',
  'autoState',
  'settings',
  'tools',
  'life',
  'history',
  'watched',
  'archive',
  'space',
  'awake',
  'snapshots',
  'lastExport',
];
/** The export's files. `got`: gather()'s, or null for an opened export. */
export function filesOfExport(d, got, what = {}) {
  let x;
  if (got)
    x = Object.assign(Object.fromEntries(FIELDS.map((k) => [k, d[k]])), {
      bg: d.bg.concat(d.answers || []).sort((a, b) => a.t - b.t),
      answers: got.answers,
      liveState: got.liveState,
      parts: got.parts,
      page: d.page ? { lines: d.lines, vods: d.vods, requests: d.requests, stats: d.stored } : null,
      pageError: d.error,
      traces: got.traces,
      missing: got.missing,
    });
  else
    x = Object.assign(Object.fromEntries(FIELDS.map((k) => [k, d[k]])), {
      bg: d.bg,
      answers: {},
      liveState: d.liveState,
      parts: d.parts || {},
      page: { lines: d.lines, vods: d.vods, requests: d.requests },
      traces: d.traces.slice().sort((a, b) => a.t - b.t),
      missing: d.missing,
    });
  const cut = what.from || (what.to && what.to < d.now) || what.vods;
  if (cut) {
    const s = sliceOf(
      Object.assign({}, d, { live: false, bg: x.bg, parts: x.parts }),
      x.traces.concat((x.page && x.page.lines) || []),
      { from: what.from || 0, to: what.to || Infinity, vods: what.vods || null },
    );
    const inside = (folder) => !what.vods || what.vods.some((k) => folder.includes(k));
    Object.assign(x, Object.fromEntries(FIELDS.map((k) => [k, s[k]])), {
      bg: s.bg,
      parts: s.parts,
      traces: s.allLines.filter((l) => l.level === 'trace'),
      page: x.page
        ? {
            lines: s.allLines.filter((l) => l.level !== 'trace'),
            vods: s.vods,
            requests: Object.fromEntries(Object.entries(x.page.requests || {}).filter(([f]) => inside(f))),
          }
        : null,
      scope: {
        title: what.title || '',
        from: what.from || undefined,
        to: what.to || undefined,
        vods: what.vods || undefined,
      },
    });
  }
  Object.assign(x, {
    note: what.note || (got ? '' : d.note) || '',
    notes: Object.keys(what.notes || {}).length ? what.notes : d.notes,
  });
  if (what.safe)
    x = Object.assign(anonymize(Object.assign({}, x, { userAgent: undefined })).data, {
      userAgent: d.userAgent,
      safe: true,
    });
  x.sounds = what.sounds;
  return exportFiles(x);
}
