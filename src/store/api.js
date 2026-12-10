// Storage worker: everything the hook can ask of the storage, through the
// worker's port (serve.js).
import { addRecords, invalidateSavedTotal, deleteSavedSegments, deleteSavedVods, expireSaved, listSaved, loadRecord, loadSavedNums, makeRoom, mergeVods, noteVodCheck, putRecord, saveRecord, updateVodInfo } from './saved-db.js';
import { clearGone, goneAdd, goneGet, goneMerge } from './gone-db.js';
import { exportSaved, importSaved, readBackupHeader } from './backup-db.js';
import { openDb } from './db.js';
import { compressVod, compressVods } from './compress-db.js';
import { setAacEncoder } from '../media/aac-wasm.js';
import { devLogAdd, devLogClear, devLogQuery, devLogRead, devRequestCounts } from './dev-db.js';

// Whether the database opens here (false e.g. in a private window).
const available = async () => !!(await openDb());

export const storeApi = {
  available, invalidateSavedTotal, loadSavedNums, loadRecord, putRecord, deleteSavedSegments, deleteSavedVods, updateVodInfo, noteVodCheck, listSaved, expireSaved, makeRoom, saveRecord,
  addRecords, mergeVods, goneAdd, goneGet, goneMerge, clearGone, exportSaved, importSaved, readBackupHeader, compressVod, compressVods, setAacEncoder,
  devLogAdd, devLogRead, devLogQuery, devLogClear, devRequestCounts,
};
// Functions whose last argument is a progress callback (sent as messages).
export const WITH_PROGRESS = new Set(['importSaved', 'compressVod', 'compressVods']);
