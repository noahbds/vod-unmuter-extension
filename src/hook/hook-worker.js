// Bundle entry: the copy of the hook in Twitch's player worker, where playlists
// and segments are downloaded. A string the page bundle carries
// (__VU_WORKER_HOOK__) and prepends to the worker's code, after the tab's id
// (page-only/worker-injection.js). It must never import from src/hook/page-only/
// or src/ui/: tools/build.mjs checks that.
import './hook-core.js';
