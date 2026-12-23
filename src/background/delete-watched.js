// Background: "Delete after I've watched it". Saved audio of the VODs watched
// whole (common/watched-ranges.js) is deleted a day after they were last
// played. Looked at every 20 minutes, with auto-save on or off.
import { api, log } from './background-state.js';
import { watchedVods } from './leave-alone.js';
import { pickTab, sendToTab, TWITCH_TABS } from './work-tab.js';
import { ACTION_DELETE, VU_STORAGE } from '../common/messages.js';
import { watchedWhole } from '../common/watched-ranges.js';

/**
 * How long after it was last played: 90% counts as watched whole, and you may
 * come back for the rest.
 */
const WAIT_MS = 24 * 36e5;
/** A VOD played this long after its last second was over: it wasn't still being recorded. */
const OVER_MS = 15 * 6e4;

/**
 * Whether a saved VOD (`v`, from the saved list) can go. `w`: what was played
 * of it; `rec`: what auto-save knows about it, if anything. When its stream
 * may have gone on after you watched, its length then isn't the whole of it:
 * kept.
 */
export function canDelete(v, w, rec, now = Date.now()) {
  if (v.pinned || !w || now - w.at < WAIT_MS || (rec && rec.live)) return false;
  const length = Math.max(w.length || 0, (rec && rec.length) || 0);
  const over = !!(rec && rec.endedAt) || (!!v.streamedAt && w.at > v.streamedAt + length * 1000 + OVER_MS);
  return over && watchedWhole(w.played, length);
}

/** The ids of the VODs open in a Twitch tab. */
async function openVods() {
  const tabs = await api.tabs.query({ url: TWITCH_TABS }).catch(() => []);
  return tabs.map((t) => (/\/videos?\/v?(\d+)/.exec(t.url || '') || [])[1]).filter(Boolean);
}

/**
 * Deletes them, when the option is on. The list is the extension's copy of
 * it, and no Twitch tab is opened for this: with none open, it waits for the
 * next look. A VOD open in a tab waits too. Auto-save doesn't save them again
 * (leave-alone.js: watched).
 */
export async function deleteWatched() {
  const { deleteWatched: on } = await api.storage.sync.get({ deleteWatched: false });
  if (!on) return;
  const { savedCache, autoState } = await api.storage.local.get({ savedCache: null, autoState: null });
  const watched = await watchedVods();
  const vods = (autoState && autoState.vods) || {};
  const open = await openVods();
  const gone = ((savedCache && savedCache.vods) || []).filter(
    (v) => v.vodId && !open.includes(String(v.vodId)) && canDelete(v, watched[v.vodId], vods[v.vodId]),
  );
  if (!gone.length) return;
  const picked = await pickTab({ open: false });
  if (!picked || picked.noAccess || picked.oldPage) return;
  const reply = await sendToTab(picked.tab.id, {
    vu: VU_STORAGE,
    action: ACTION_DELETE,
    vodKeys: gone.map((v) => v.vod),
  });
  if (reply && !reply.error)
    log('info', `saved audio of ${gone.length} VOD(s) you watched deleted (${gone.map((v) => v.vodId).join(', ')})`);
}
