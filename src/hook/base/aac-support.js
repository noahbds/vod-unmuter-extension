// Can this browser make AAC at all? (Firefox: with the WebAssembly encoder.)
// Told to the UI, so it doesn't promise compressed saves that won't happen.
// (Compressing itself happens in the storage worker: compress-db.js.)
import { canEncodeAac } from '../../common/aac-config.js';

export let aacSupported = null;
(async () => {
  try {
    aacSupported = await canEncodeAac();
  } catch (e) {
    aacSupported = false;
  }
})();
