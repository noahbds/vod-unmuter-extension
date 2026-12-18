// Dev version (hook, background, Dev page, tests). Pure: no state.
import { strangeIn } from './never.js';
import { folderInfo } from './signals.js';

// Twitch's answers kept as text for the Dev page: VOD playlists and API
// replies. They carry private things (the viewer's IP address, country and
// account id, access tokens), so they are cleaned BEFORE they are kept, from
// lists of what is known to be safe: anything new shows its name, not its
// value ("…").

/** Characters (a 48 h VOD's playlist is about 400,000) */
export const ANSWER_MAX = 500000;

const GQL = /^https:\/\/gql\.twitch\.tv\/gql\b/;
/** A URL without its query. */
const pathOf = (url) => String(url || '').split(/[?#]/)[0];
/**
 * What a URL's answer is, or null when it isn't kept (files, live streams,
 * ads): { kind, vod (folder), q, vodId }.
 */
export function answerKind(url) {
  const path = pathOf(url);
  if (GQL.test(path)) return { kind: 'API' };
  if (!/\.m3u8$/.test(path) || /\/v\d+\/playlist\//.test(path)) return null;
  const master = /\/vod\/(?:v\d+\/)?(\d+)\.m3u8$/.exec(path);
  if (master) return { kind: 'master playlist', vodId: master[1] };
  const [folder, q] = path.split('/').slice(-3);
  return folderInfo(folder).channel ? { kind: 'quality playlist', vod: folder, q } : null;
}
/** The VOD folder a master playlist leads to. */
export function folderOf(text) {
  for (const m of String(text).matchAll(/^https?:\/\/[^\s?#]+/gm)) {
    const f = m[0].split('/').slice(-3)[0];
    if (folderInfo(f).channel) return f;
  }
  return '';
}

// Cleaning.
const IP =
  /\b\d{1,3}(?:\.\d{1,3}){3}\b|(?:\b[0-9a-f]{1,4}:){3,7}(?::?[0-9a-f]{1,4})?|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?/gi;
/** Free text: URLs without their query (tokens), no IP address. */
const cleanText = (s) =>
  String(s)
    .replace(/(https?:\/\/[^\s"'?#\\]+)[?#][^\s"'\\]*/g, '$1?…')
    .replace(IP, '…');

const SAFE_TAGS =
  /^#(EXTM3U|EXTINF|ID3-EQUIV-TDTG|EXT-X-(VERSION|TARGETDURATION|MEDIA-SEQUENCE|DISCONTINUITY|DISCONTINUITY-SEQUENCE|PLAYLIST-TYPE|ENDLIST|STREAM-INF|MEDIA|MAP|BYTERANGE|BITRATE|GAP|PROGRAM-DATE-TIME|INDEPENDENT-SEGMENTS|START|TWITCH-ELAPSED-SECS|TWITCH-TOTAL-SECS))(:|$)/;
/** (as hook/player/playlists.js) */
const SAFE_DATA = new Set(['ORIGIN', 'CLUSTER', 'MANIFEST-CLUSTER', 'SUPPRESS', 'ABS']);
/** A playlist tag line made safe to keep: only known tags and data, no tokens or IP addresses. */
function cleanTag(line) {
  if (SAFE_TAGS.test(line)) return cleanText(line);
  const data = /^#EXT-X-SESSION-DATA:.*DATA-ID="([^"]*)"/.exec(line);
  if (data && SAFE_DATA.has(data[1])) return cleanText(line);
  if (data) return `#EXT-X-SESSION-DATA:DATA-ID="${data[1]}",VALUE="…"`;
  const at = line.indexOf(':');
  if (!/^#[A-Z0-9-]+(:|$)/.test(line)) return '#…';
  if (at < 0) return line;
  const names = [...line.slice(at + 1).matchAll(/(?:^|,)([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(
    (m) => `${m[1]}=${SAFE_DATA.has(m[1]) ? cleanText(m[2]) : '…'}`,
  );
  return `${line.slice(0, at)}:${names.join(',') || '…'}`;
}
/** A playlist made safe to keep: cleanTag for tags, file names without their query. */
export const cleanPlaylist = (text) =>
  String(text)
    .split(/\r?\n/)
    .map((l) => (l[0] === '#' ? cleanTag(l) : cleanText(l.replace(/[?#].*$/, l.includes('?') ? '?…' : ''))))
    .join('\n');

const PRIVATE_KEY =
  /token|signature|secret|password|cookie|email|phone|birth|country|geoblock|session|device|integrity|^cursor$|(^|_)ip($|_)|^ipaddress$/i;
const TOKEN_SAFE = new Set([
  'vod_id',
  'expires',
  'chansub',
  'restricted_bitrates',
  'privileged',
  'https_required',
  'version',
  'authorization',
  'forbidden',
  'reason',
  'maximum_resolution',
  'maximum_resolution_reasons',
  'maximum_video_bitrate_kbps',
  'maximum_video_bitrate_kbps_reasons',
  'channel_name',
  'is_dvr',
  'platform',
]);
/** In the "reasons": { QUAD_HD: ['AUTHZ_NOT_LOGGED_IN'] } */
const QUALITY_NAME = /^[A-Z_]+$/;
/** An access token's own fields: their names, and the values known to be safe. */
function cleanToken(v, safe = false) {
  if (Array.isArray(v)) return safe ? v.map((x) => cleanToken(x, true)) : '…';
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        k,
        TOKEN_SAFE.has(k) || (safe && QUALITY_NAME.test(k)) ? cleanToken(x, true) : '…',
      ]),
    );
  return safe ? v : '…';
}
/**
 * A JSON answer made safe to keep. A token that isn't readable is left out.
 * The viewer (currentUser, or whose follows these are) is kept as a role, not
 * as who they are.
 */
export function cleanJson(v) {
  if (typeof v === 'string') return cleanText(v);
  if (Array.isArray(v)) return v.map(cleanJson);
  if (!v || typeof v !== 'object') return v;
  if (typeof v.signature === 'string' && typeof v.value === 'string') {
    let token = '…';
    try {
      token = cleanToken(JSON.parse(v.value));
    } catch (e) {}
    return { value: token, signature: '…' };
  }
  const viewer = 'follows' in v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => {
      if (/AccessToken$/.test(k)) return [k, cleanJson(x)];
      if (k === 'currentUser' && x && typeof x === 'object')
        return [k, cleanJson(Object.assign({ follows: undefined }, x))];
      return [
        k,
        x !== null && x !== undefined && (PRIVATE_KEY.test(k) || (viewer && k !== 'follows' && k !== '__typename'))
          ? '…'
          : cleanJson(x),
      ];
    }),
  );
}

/**
 * One answer, ready to keep.
 * What an API request asked, without the login it was sent with.
 */
function askedOf(body) {
  try {
    const b = JSON.parse(body);
    const fields =
      String(b.query || '')
        .replace(/^\s*query\s*\([^)]*\)/, '')
        .match(/(?:^|[{\n])\s*(?:\w+:\s*)?(\w+)\(/g) || [];
    const first = fields.length ? /(\w+)\($/.exec(fields[0])[1] : '';
    return {
      name: b.operationName || (first ? first + (fields.length > 1 ? ` ×${fields.length}` : '') : 'request'),
      request: cleanJson({ operationName: b.operationName, query: b.query, variables: b.variables }),
      key: String(body),
    };
  } catch (e) {
    return { name: 'request', request: undefined, key: '' };
  }
}
/** A number for a text: the same text gives the same one. */
function hash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `${s.length}.${h}`;
}

/**
 * { vod, q, name, key (same request), same (same content), text, data }, or
 * null. A body that isn't JSON (an error page) is kept as text. Each API reply
 * has its own request id and duration: left out when comparing content.
 */
export function readAnswer({ url, body, status, ms, headers, text }) {
  const what = answerKind(url);
  if (!what) return null;
  const raw = String(text || '');
  const data = { kind: what.kind, url: pathOf(url), status, ms, characters: raw.length, headers };
  let out,
    name = what.kind,
    same,
    key = data.url;
  if (what.vodId) data.vodId = what.vodId;
  if (what.kind === 'API') {
    const asked = askedOf(body);
    name = `API, ${asked.name}`;
    data.asked = asked.request;
    key += ' ' + hash(asked.key);
  }
  if (raw.startsWith('#EXTM3U')) {
    out = cleanPlaylist(raw);
    const strange = what.kind === 'API' ? [] : strangeIn(raw, what.kind.split(' ')[0]);
    if (strange.length) data.strange = strange;
  } else {
    let json;
    try {
      json = JSON.parse(raw);
    } catch (e) {}
    if (json === undefined) out = cleanText(raw).slice(0, 4000);
    else {
      const clean = cleanJson(json);
      out = JSON.stringify(clean, null, 1);
      if (clean && typeof clean === 'object' && !Array.isArray(clean))
        same = JSON.stringify(Object.assign({}, clean, { extensions: undefined }));
    }
  }
  if (out.length > ANSWER_MAX) {
    data.cut = out.length - ANSWER_MAX;
    out = `${out.slice(0, ANSWER_MAX)}\n… ${data.cut} more characters`;
  }
  return {
    vod: what.vod || (what.vodId ? folderOf(raw) : ''),
    q: what.q || '',
    name,
    key,
    same: hash(same === undefined ? out : same),
    text: out,
    data,
  };
}
/** A kept answer's id: its time and a few random characters. */
export const answerId = (t) => `${t.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
/** A kept answer's title: name, HTTP status, size. */
export const answerTitle = (a, note = '') =>
  `${a.name}: HTTP ${a.data.status}, ${a.data.characters.toLocaleString('en')} characters${note}`;
