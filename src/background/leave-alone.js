// Background: the VODs auto-save leaves alone, because you don't need their
// sound (any more): you deleted what was saved, or you watched it whole
// (leaveAlone).
import { api, log, updateState } from './background-state.js';
import { addPlayed, watchedWhole } from '../common/watched-ranges.js';

/** How long a deletion is remembered: Twitch's own limit for a VOD. */
const DELETED_DAYS = 61;
/** How long what was played is kept (auto-save only looks at VODs ended less than 7 days ago). */
const WATCHED_DAYS = 14;
/** The longest a VOD can be, in seconds (Twitch cuts streams at 48 h). */
const LONGEST_VOD = 60 * 3600;
/** Whether `id` looks like a Twitch VOD id. */
const isVodId = (id) => /^\d{1,20}$/.test(String(id));
/** Removes the entries of `map` older than `days` (`when(entry)`: its time). */
const dropOld = (map, days, when) => {
  for (const [id, x] of Object.entries(map)) if (Date.now() - when(x) > days * 864e5) delete map[id];
};

/** You deleted what was saved of these VODs: auto-save leaves them alone. */
export async function noteDeleted(vodIds) {
  const ids = vodIds.map(String).filter(isVodId);
  if (!ids.length) return;
  await updateState((state) => {
    state.deleted = Object.assign({}, state.deleted);
    dropOld(state.deleted, DELETED_DAYS, (at) => at);
    for (const id of ids) {
      state.deleted[id] = Date.now();
      if (state.vods[id])
        Object.assign(state.vods[id], { done: true, skip: 'deleted', saved: 0, bytes: 0, error: null, retryAfter: 0 });
    }
  });
  log(
    'info',
    `auto-save: ${ids.length} VOD(s) whose saved audio you deleted won't be auto-saved again (${ids.join(', ')})`,
  );
}

/**
 * "Save it again", on the VOD's page. `watched`: forget what was played of it
 * too (the dev version's "Allow again").
 */
export async function noteWanted(vodId, watched = false) {
  const id = String(vodId);
  const { autoState } = await api.storage.local.get({ autoState: {} });
  if (watched)
    await changePlayed((all) => {
      delete all[id];
    });
  else if (!((autoState && autoState.deleted) || {})[id]) return;
  await updateState((state) => {
    state.deleted = Object.assign({}, state.deleted);
    delete state.deleted[id];
    if (state.vods[id])
      Object.assign(state.vods[id], { done: false, skip: null, lastRun: 0, checkedMutedSeconds: null });
  });
}

/** The last write of what was played: one at a time, since two tabs can play. */
let writes = Promise.resolve();
/** You played `from`–`to` (seconds) of a VOD, `length` seconds long as the player says. */
export function notePlayed(vodId, from, to, length) {
  if (!isVodId(vodId) || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || to > LONGEST_VOD)
    return writes;
  return changePlayed((all) => {
    const known = length > 0 && length <= LONGEST_VOD ? Number(length) : (all[vodId] || {}).length;
    all[vodId] = { at: Date.now(), played: addPlayed((all[vodId] || {}).played, from, to) };
    if (known) all[vodId].length = known;
  });
}
/** Applies `change` to the stored "watchedVods", once the previous write is done. */
function changePlayed(change) {
  writes = writes
    .then(async () => {
      const { watchedVods } = await api.storage.local.get({ watchedVods: {} });
      dropOld(watchedVods, WATCHED_DAYS, (x) => x.at);
      change(watchedVods);
      await api.storage.local.set({ watchedVods });
    })
    .catch(() => {});
  return writes;
}
/** What was played of each VOD: vodId -> { at, played }. */
export const watchedVods = async () => (await api.storage.local.get({ watchedVods: {} })).watchedVods;
/** Resolves once every write so far is done (dev tools). */
export const waitLeaveAloneIdle = () => writes.then(() => {});

/**
 * Why to leave this VOD alone: '' | 'deleted' | 'watched'. Not while it's
 * live: what was watched isn't the whole of it yet.
 * - deleted: you deleted what was saved (in the menu, or on the VOD's page).
 *   Kept in autoState.deleted: vodId -> when. "Save it again" on its page
 *   undoes it.
 * - watched: you watched it whole (common/watched-ranges.js). What was played
 *   is kept in storage.local "watchedVods": vodId -> { at, played: [[from,
 *   to], …], length }.
 * (Saves removed by the storage limit or the "delete after" setting are not
 * in here: those VODs just stay done.)
 */
export function leaveAlone(id, { deleted, watched, live, length }) {
  if (deleted && deleted[id]) return 'deleted';
  return !live && watched && watched[id] && watchedWhole(watched[id].played, length) ? 'watched' : '';
}
