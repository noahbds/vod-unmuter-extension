// Hook module, page only (never in the player worker): see src/hook/page-entry.js.
//
// What the page offers the popup's requests (page-bridge.js: compression)
// and the tests: saved audio, kept by the storage host (src/store/). Backup
// files are made and read by the extension's backup page (popup/backup.js).
import { scope } from '../shared/scope.js';
import { IS_PAGE } from '../shared/state.js';
import { clearGone } from '../storage/gone-cache.js';
import { deleteSavedVod, deleteSavedVods, expireSaved, listSaved, updateVodInfo } from '../storage/saved-audio.js';
import { compressSaved } from '../recovery/compress-jobs.js';

// Only the page instance manages the database for the popup / UI.
if (IS_PAGE) {
  scope.__vodUnmuterStore = {
    list: listSaved, remove: deleteSavedVod, removeMany: deleteSavedVods, expire: expireSaved,
    clearGone, compressSaved,
    pin: (vod, pinned) => updateVodInfo(vod, { pinned: !!pinned }),
  };
}
