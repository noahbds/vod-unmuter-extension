// Storage host: everything the hook (through the host's port) and the
// popup (directly: it is the extension's own page) can ask of the storage.
import { addRecords, invalidateSavedTotal, deleteSavedSegments, deleteSavedVods, expireSaved, listSaved, loadRecord, loadSavedNums, makeRoom, mergeVods, putRecord, updateVodInfo } from './saved-db.js';
import { clearGone, goneAdd, goneGet, goneMerge } from './gone-db.js';
import { exportSaved, importSaved, readBackupHeader } from './backup-db.js';
import { openDb } from './db.js';
import { compressVod, compressVods } from './compress-db.js';

// Whether the database opens here (false e.g. in a private window).
const available = async () => !!(await openDb());

export const storeApi = {
  available, invalidateSavedTotal, loadSavedNums, loadRecord, putRecord, deleteSavedSegments, deleteSavedVods, updateVodInfo, listSaved, expireSaved, makeRoom,
  addRecords, mergeVods, goneAdd, goneGet, goneMerge, clearGone, exportSaved, importSaved, readBackupHeader, compressVod, compressVods,
};
// Functions whose last argument is a progress callback (sent as messages).
export const WITH_PROGRESS = new Set(['importSaved', 'compressVod', 'compressVods']);
