// What the page offers the backup page (ui/full-pages/backup-page.js) and the popup's
// requests (page-bridge.js): saved audio, kept by the storage worker
// (src/store-worker/). Backup files are made and read there too.
import { scope } from '../../common/global-scope.js';
import { IS_PAGE, post } from '../base/hook-state.js';
import { callStore } from '../saved-audio/store-client.js';
import { clearGone } from '../saved-audio/deleted-files.js';
import {
  deleteSavedVod,
  deleteSavedVods,
  expireSaved,
  listSaved,
  noteStorageFull,
  updateVodInfo,
} from '../saved-audio/saved-parts.js';
import { compressSaved } from '../recovery/compress-requests.js';

/** A backup file of these VODs (all if none given). */
export const exportSaved = (vodKeys, extra) => callStore('exportSaved', [vodKeys, extra]);
/** A backup file's header (throws if it isn't one). */
export const readBackupHeader = (file) => callStore('readBackupHeader', [file]);

/** Adds what is in the file; open VODs use it right away. */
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
    list: listSaved,
    remove: deleteSavedVod,
    removeMany: deleteSavedVods,
    expire: expireSaved,
    exportSaved,
    importSaved,
    readBackupHeader,
    clearGone,
    compressSaved,
    pin: (vod, pinned) => updateVodInfo(vod, { pinned: !!pinned }),
    // Dev version (src/pages/dev/dev.html): the persistent log (dev/collect/store-worker/dev-db.js).
    devLog: (limit, since) => callStore('devLogRead', [limit, since]),
    devTrace: (filter) => callStore('devLogQuery', [Object.assign({}, filter, { traces: true })]),
    devRequests: (since) => callStore('devRequestCounts', [since]),
    devLogClear: () => callStore('devLogClear'),
  };
}
