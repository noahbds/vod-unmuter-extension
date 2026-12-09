// Hook module, page only (never in the player worker): see src/hook/page-entry.js.
//
// What the page offers the backup page (ui/backup-page.js) and the popup's
// requests (page-bridge.js): saved audio, kept by the storage worker
// (src/store/). Backup files are made and read there too.
import { scope } from '../shared/scope.js';
import { IS_PAGE, post } from '../shared/state.js';
import { callStore } from '../storage/client.js';
import { clearGone } from '../storage/gone-cache.js';
import { deleteSavedVod, deleteSavedVods, expireSaved, listSaved, noteStorageFull, updateVodInfo } from '../storage/saved-audio.js';
import { compressSaved } from '../recovery/compress-jobs.js';

export const exportSaved = (vodKeys, extra) => callStore('exportSaved', [vodKeys, extra]);
export const readBackupHeader = (file) => callStore('readBackupHeader', [file]);

// Adds what is in the file; open VODs use it right away.
export async function importSaved(file, onProgress) {
  const out = await callStore('importSaved', [file], onProgress);
  if (!out) throw new Error('Saved audio is not available on this page.');
  if (out.storageFull) noteStorageFull();
  for (const vodKey of out.vodKeys || []) post({ type: 'savedChanged', vodKey });
  delete out.vodKeys;
  return out;
}

// Only the page instance manages the database for the popup / UI.
if (IS_PAGE) {
  scope.__vodUnmuterStore = {
    list: listSaved, remove: deleteSavedVod, removeMany: deleteSavedVods, expire: expireSaved,
    exportSaved, importSaved, readBackupHeader, clearGone, compressSaved,
    pin: (vod, pinned) => updateVodInfo(vod, { pinned: !!pinned }),
    // Dev version (popup/dev.html): the persistent log (store/dev-db.js).
    devLog: (limit, since) => callStore('devLogRead', [limit, since]),
    devTrace: (filter) => callStore('devLogQuery', [Object.assign({}, filter, { traces: true })]),
    devRequests: (since) => callStore('devRequestCounts', [since]),
    devLogClear: () => callStore('devLogClear'),
  };
}
