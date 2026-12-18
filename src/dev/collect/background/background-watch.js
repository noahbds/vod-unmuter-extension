// Background, dev version only (imported by background-tools.js, which the
// release build empties). What has to be noted while no Dev page is open, all
// in storage.local:
//   devArchive    one small record per VOD, for good (dev/analysis/archive.js)
import { api, devTrace, isDevMode, session } from '../../../background/background-state.js';
import { sendHooks, TWITCH_TABS } from '../../../background/work-tab.js';
import { ACTION_DEV, VU_STORAGE } from '../../../common/messages.js';
import { addSample, addToArchive, fromBackground, sampleOf } from '../../analysis/archive.js';
import { addAwake } from '../../analysis/coverage.js';
import { heldState } from './held.js';

//   devSpace      the used storage over time [{ at, b, p, v, q }]
//   devAwake      when the browser was running [[from, to, how it began]]
//   devSnapshots  the State tab at the moment a problem appeared
// and as traces, the messages to the Twitch tabs that got no good answer.

const SNAPSHOTS = 6,
  SNAPSHOT_EVERY_MS = 10 * 6e4;
let writes = Promise.resolve();
/** One change at a time: these are read, changed and written. */
function change(key, empty, how) {
  writes = writes
    .then(async () => {
      if (!isDevMode()) return;
      const was = (await api.storage.local.get({ [key]: empty }))[key] || empty;
      const now = await how(was);
      if (now && now !== was) await api.storage.local.set({ [key]: now });
    })
    .catch(() => {});
  return writes;
}

/**
 * Running, asleep or closed.
 * Every start of this worker and every alarm (at least one every 2 minutes)
 * says the browser is running.
 */
export const noteAwake = (at, how) => change('devAwake', [], (list) => addAwake(list, at, how));

/** Long-term archive and used storage. */
const archive = () =>
  change('devArchive', {}, async (old) => {
    const { autoState, devRuns, devMuteWatch } = await api.storage.local.get({
      autoState: {},
      devRuns: [],
      devMuteWatch: {},
    });
    const now = addToArchive(old, fromBackground({ autoState, runs: devRuns, muteWatch: devMuteWatch }));
    return JSON.stringify(now) === JSON.stringify(old) ? old : now;
  });
/** Adds a sample of the storage used to devSpace (when the cache has one). */
const space = (cache) =>
  cache && cache.at
    ? change('devSpace', [], (list) =>
        !list.length && !(cache.vods && cache.vods.length) ? list : addSample(list, sampleOf(cache)),
      )
    : null;
let soon = null;
/** Archives the background's state in 1.5 s (once for several changes). */
const archiveSoon = () => {
  if (!soon)
    soon = setTimeout(() => {
      soon = null;
      archive();
    }, 1500);
};
/** Cancels the archive waiting; resolves once the writes are done. */
export function cancelWatchSoon() {
  if (soon) {
    clearTimeout(soon);
    soon = null;
  }
  return writes.then(() => {});
}

/** A picture of the state when something goes wrong. */
async function pageState() {
  for (const tab of await api.tabs.query({ url: TWITCH_TABS }).catch(() => [])) {
    const asked = api.tabs
      .sendMessage(tab.id, { vu: VU_STORAGE, action: ACTION_DEV, dev: { act: 'state' } }, { frameId: 0 })
      .catch(() => null);
    const r = await Promise.race([asked, new Promise((ok) => setTimeout(() => ok(null), 4000))]);
    if (r && r.tabs) return r;
  }
  return null;
}
/**
 * Keeps a picture of the background's and the page's state for an alert (at
 * most every SNAPSHOT_EVERY_MS).
 */
const snapshot = (alert) =>
  change('devSnapshots', [], async (list) => {
    if (list.length && Date.now() - list[list.length - 1].at < SNAPSHOT_EVERY_MS) return list;
    const [background, page] = await Promise.all([heldState(api, session), pageState()]);
    return list
      .concat({ at: Date.now(), why: alert.text, kind: alert.kind, vod: alert.vod || '', background, page })
      .slice(-SNAPSHOTS);
  });

api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ([changes.autoState, changes.devRuns, changes.devMuteWatch].some((c) => c && c.newValue !== undefined))
    archiveSoon();
  if (changes.savedCache) space(changes.savedCache.newValue);
  if (changes.devAlerts) {
    const before = changes.devAlerts.oldValue || {};
    const fresh = Object.entries(changes.devAlerts.newValue || {}).filter(
      ([k, a]) => !before[k] && Date.now() - a.at < 5 * 6e4,
    );
    if (fresh.length) snapshot(fresh[fresh.length - 1][1]);
  }
});
// (what was there before this version)
setTimeout(archiveSoon, 2000);

// Messages to the Twitch tabs.
const LATE_MS = 5000;
const SLOW_BY_DESIGN = /diag|autocompress|compress|follows|autosave/i;
/**
 * Tabs closed lately (tabId -> when): one closed while a message was on its
 * way can't answer it, and that's not the tab's fault (e.g. our own tab,
 * closed once nothing needs it, just as the Dev page asks it something).
 */
const closed = new Map();
api.tabs.onRemoved.addListener((tabId) => {
  closed.set(tabId, Date.now());
  for (const [id, at] of closed) if (Date.now() - at > 5 * 6e4) closed.delete(id);
});
/**
 * - The Dev page's own questions (its tools, its reading of the log): only the
 *   bad ones. Slow isn't bad for them: an export reads the whole log.
 */
sendHooks.sent = (tabId, message, reply, ms) => {
  if (!isDevMode()) return;
  if (!reply && closed.has(tabId) && closed.get(tabId) >= Date.now() - ms) return;
  const what = [message && message.vu, message && message.action, message && message.dev && message.dev.act]
    .filter(Boolean)
    .join(' ');
  const error = reply && reply.error && reply.error !== 'unavailable' ? String(reply.error).slice(0, 200) : undefined;
  const devOwn = !!(message && (message.action === ACTION_DEV || /^dev/.test(message.action || '')));
  const outcome = !reply
    ? 'none'
    : error
      ? 'error'
      : ms > LATE_MS && !devOwn && !SLOW_BY_DESIGN.test(what)
        ? 'late'
        : 'answered';
  if (outcome === 'answered' && devOwn) return;
  devTrace(
    'message',
    `background → tab ${tabId}, ${what}: ${outcome === 'none' ? `no answer in ${ms} ms` : outcome === 'error' ? `failed: ${error}` : `answered in ${ms} ms`}`,
    { from: 'background', to: 'page', tabId, what, outcome, ms, error },
  );
};
