// Every request the extension makes to Twitch for a VOD's files, counted
// per VOD folder, per kind and per answer, as the simulation
// (test/simulation/simulation.test.mjs) counts them, but on the real Twitch.
// Counted in every version (a few numbers per VOD), only shown in the dev
// version.

/**
 * VOD folder URL -> { started, kinds: { kind: { status: n } }, bytes, handed }.
 * The dev version logs them after each check and save, keeps them with the
 * VOD's check history, and the Dev page shows them; wasted requests (the
 * same deleted file asked twice, saving that asks other qualities) show
 * there. Kinds:
 *   check   a check asking whether a file exists (body not downloaded,
 *           unless saving takes it: `handed`)
 *   save    downloading a part to save it
 *   lead    the end of the part before a muted stretch (seamless joins)
 *   play    for the player: the file it plays, or another quality's sound
 *   probe   for the player: asking whether a file exists, while it waits
 */
export const requestStats = new Map();

/** A file URL's quality folder. */
const folderOf = (url) =>
  String(url)
    .split(/[?#]/)[0]
    .replace(/[^/]+\/[^/]+$/, '');

/**
 * `status`: the HTTP status, or 'error' (network error, aborted).
 * `bytes`: the body size, when it was downloaded.
 */
export function countRequest(url, kind, status, bytes = 0) {
  const folder = folderOf(url);
  if (!folder) return;
  let s = requestStats.get(folder);
  if (!s) {
    s = { started: Date.now(), kinds: {}, bytes: 0, handed: 0 };
    requestStats.set(folder, s);
  }
  const k = s.kinds[kind] || (s.kinds[kind] = {});
  k[status] = (k[status] || 0) + 1;
  s.bytes += Number(bytes) || 0;
}
/** Counts a file handed to the player as it is. */
export function countHanded(url) {
  const s = requestStats.get(folderOf(url));
  if (s) s.handed++;
}
/** An answer's size from its content-length, or 0. */
export const bodySize = (r) => Number(r && r.headers && r.headers.get && r.headers.get('content-length')) || 0;

/**
 * "check 200×289 403×330 · save 200×257 · lead 200×13 · 32 saved straight
 * from a check · 71.2 MB downloaded"
 */
export function describeRequests(vodBase) {
  const s = requestStats.get(vodBase);
  if (!s) return 'none yet';
  const order = ['check', 'probe', 'save', 'lead', 'trail', 'play'];
  const kinds = Object.keys(s.kinds).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const total = kinds.reduce((n, k) => n + Object.values(s.kinds[k]).reduce((a, b) => a + b, 0), 0);
  return (
    `${total} request(s): ` +
    kinds
      .map(
        (k) =>
          `${k} ${Object.entries(s.kinds[k])
            .map(([st, n]) => `${st}×${n}`)
            .join(' ')}`,
      )
      .join(' · ') +
    (s.handed ? ` · ${s.handed} saved straight from a check` : '') +
    ` · ${(s.bytes / 1e6).toFixed(1)} MB downloaded`
  );
}

/** A copy, for the check history and the Dev page. */
export function requestSnapshot(vodBase) {
  const s = requestStats.get(vodBase);
  return s ? JSON.parse(JSON.stringify(s)) : null;
}
/** A copy of every folder's request statistics. */
export function allRequestStats() {
  const out = {};
  for (const [folder, s] of requestStats) out[folder] = JSON.parse(JSON.stringify(s));
  return out;
}
