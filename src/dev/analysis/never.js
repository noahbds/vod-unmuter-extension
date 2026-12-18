/**
 * Dev version (storage worker, Dev page, tests). Pure.
 *
 * What must never happen, looked for in each line as it is written: one that
 * breaks a rule is a bug, whatever the rest says (dev/analysis/aggregate.js keeps them,
 * the icon alerts, and an automatic export keeps what was around it).
 * And what Twitch answered that this version has never seen.
 */
const size = (n) => Number(n) || 0;
/**
 * [id, what, (line, data) => a text, or '']. A check's parts add up with
 * those skipped (some of the deleted, not checked one by one).
 */
export const NEVER = [
  [
    'empty',
    'A part saved without sound',
    (l, d) =>
      l.stage === 'save' &&
      /^part \d+ saved/.test(l.text) &&
      (size(d.storedBytes) <= 0 || (d.audio && d.audio.frames === 0))
        ? `${d.storedBytes || 0} bytes, ${d.audio ? d.audio.frames : '?'} frames`
        : '',
  ],
  [
    'grown',
    'Stored bigger than its own sound',
    (l, d) =>
      l.stage === 'save' &&
      /^part \d+ saved/.test(l.text) &&
      d.audio &&
      size(d.audio.bytes) > 0 &&
      size(d.storedBytes) > d.audio.bytes * 1.05 + 2000
        ? `${d.storedBytes} bytes for ${d.audio.bytes} of sound`
        : '',
  ],
  [
    'phantom',
    'Restorable, though every file was deleted',
    (l, d) =>
      l.stage === 'check' &&
      d.source &&
      !d.savedCopy &&
      !d.confirmedByPlayback &&
      Array.isArray(d.asked) &&
      d.asked.length &&
      d.asked.every((a) => /^deleted/.test(a.answer))
        ? `source ${d.source}`
        : '',
  ],
  [
    'count',
    "A check whose parts don't add up",
    (l, d) => {
      const m = l.stage === 'check' && /^check done.*?(\d+)\/(\d+) restorable/.exec(l.text);
      if (!m || d.deleted === undefined) return '';
      const n = size(d.restored) + size(d.deleted) + size(d.unknown);
      return n !== Number(m[2])
        ? `${n} counted, ${m[2]} muted`
        : size(d.skipped) > size(d.deleted)
          ? `${d.skipped} skipped, only ${d.deleted} deleted`
          : '';
    },
  ],
  [
    'more',
    'More than there is',
    (l, d) => {
      const r = l.stage === 'auto-save' && d.vodId && d.result;
      return r && r.ok && (size(r.restorable) > size(r.muted) || size(r.saved) > size(r.muted))
        ? `${r.saved} saved, ${r.restorable} restorable, of ${r.muted} muted`
        : '';
    },
  ],
  [
    'silent',
    'Played muted, though it was saved',
    (l, d) =>
      l.stage === 'play' &&
      d.savedCopy &&
      d.sourceBefore === 'saved' &&
      d.result !== undefined &&
      !d.sourceAfter &&
      !/aborted/.test(l.text)
        ? String(d.result).slice(0, 120)
        : '',
  ],
  [
    'swelled',
    'Compression made it bigger',
    (l, d) => (l.stage === 'compress' && d.changed > 0 && d.freedBytes < 0 ? `${-d.freedBytes} bytes more` : ''),
  ],
];
export const NEVER_TITLE = Object.fromEntries(NEVER.map(([id, t]) => [id, t]));
/** - another shape */
export function brokenRules(l) {
  if (l.fault || !l.data || typeof l.data !== 'object') return [];
  const out = [];
  for (const [id, , test] of NEVER) {
    let text = '';
    try {
      text = test(l, l.data);
    } catch (e) {}
    if (text) out.push({ id, text });
  }
  return out;
}

// What Twitch changed.
const TAGS =
  /^#(EXTM3U|EXTINF|ID3-EQUIV-TDTG|EXT-X-(VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY|DISCONTINUITY-SEQUENCE|PLAYLIST-TYPE|ENDLIST|STREAM-INF|MEDIA|MAP|BYTERANGE|BITRATE|GAP|PROGRAM-DATE-TIME|INDEPENDENT-SEGMENTS|START|SESSION-DATA|TWITCH-ELAPSED-SECS|TWITCH-TOTAL-SECS|TWITCH-INFO|TWITCH-DISCONTINUITY))(:|$)/;
const SESSION = new Set([
  'ABS',
  'CLUSTER',
  'MANIFEST-CLUSTER',
  'ORIGIN',
  'SERVING-ID',
  'SUPPRESS',
  'USER-COUNTRY',
  'USER-IP',
  'B',
  'C',
  'D',
  'FUTURE',
  'NODE',
  'MANIFEST-NODE',
  'MANIFEST-NODE-TYPE',
  'SERVER-TIME',
  'STREAM-TIME',
  'REGION',
  'TRANSCODESTACK',
  'TRANSCODEMODE',
  'VIDEO-SESSION-ID',
  'BROADCAST-ID',
  'com.amazon.ivs.unavailable-media',
]);
const QUALITY = /^(chunked|audio_only|\d{3,4}p\d{2,3})$/,
  NEED = {
    master: ['#EXT-X-STREAM-INF'],
    quality: ['#EXTINF', '#EXT-X-TARGETDURATION', '#EXT-X-PLAYLIST-TYPE', '#EXT-X-TWITCH-TOTAL-SECS'],
  };
/** Whether a quality name is one Twitch uses. */
export const knownQuality = (q) => QUALITY.test(q);
/** `kind`: 'master' or 'quality'. Names only, never values. */
export function strangeIn(text, kind) {
  const out = new Set(),
    seen = new Set();
  for (const l of String(text).split(/\r?\n/)) {
    if (!l) continue;
    if (l[0] === '#') {
      const name = l.split(':')[0];
      seen.add(name);
      if (!TAGS.test(l)) out.add(`new tag ${name.slice(0, 60)}`);
      const id = name === '#EXT-X-SESSION-DATA' && /DATA-ID="([^"]*)"/.exec(l);
      if (id && !SESSION.has(id[1])) out.add(`new session field ${id[1].slice(0, 60)}`);
    } else {
      const file = l.split(/[?#]/)[0],
        m = /(?:^|\/)\d+(-[\w-]+)?\.(\w+)$/.exec(file);
      if (kind === 'quality') {
        if (!m) out.add('a file name of another shape');
        else {
          if (m[1] && !/^-(un)?muted$/.test(m[1])) out.add(`new file suffix "${m[1].slice(0, 30)}"`);
          if (!/^(ts|mp4)$/.test(m[2])) out.add(`new file type ".${m[2].slice(0, 10)}"`);
        }
      } else if (kind === 'master') {
        const q = file.split('/').slice(-2)[0];
        if (/^https?:/.test(file) && q && !knownQuality(q)) out.add(`new quality "${q.slice(0, 30)}"`);
      }
    }
  }
  if (seen.has('#EXTM3U')) for (const t of NEED[kind] || []) if (!seen.has(t)) out.add(`missing ${t}`);
  return [...out].slice(0, 20);
}
