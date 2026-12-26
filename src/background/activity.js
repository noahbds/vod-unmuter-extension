// Background: "Recent activity" in the menu's Auto-save tab: what auto-save
// saved, missed or failed to save lately. Kept in storage.local
// ("autoHistory"), the oldest first: { at, vodId, channel, title, saved,
// muted, restorable, bytes, error, limitReached }.
import { api } from './background-state.js';

/** How many results are kept. */
const KEPT = 200;
/** Results of one VOD this close are one entry: a stream's muting comes in several steps. */
const SAME_MS = 12 * 36e5;

/** The last write: the next one waits for it. */
let writes = Promise.resolve();

/** Adds a result. It replaces the same VOD's last one when both worked, or failed the same way. */
export function noteActivity(entry) {
  writes = writes
    .then(async () => {
      const { autoHistory } = await api.storage.local.get({ autoHistory: [] });
      const same = autoHistory.findLastIndex((x) => x.vodId === entry.vodId);
      const old = autoHistory[same];
      if (old && entry.at - old.at < SAME_MS && (old.error || '') === (entry.error || '')) autoHistory.splice(same, 1);
      await api.storage.local.set({ autoHistory: autoHistory.concat(entry).slice(-KEPT) });
    })
    .catch(() => {});
  return writes;
}
