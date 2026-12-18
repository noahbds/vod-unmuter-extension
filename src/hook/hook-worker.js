// Bundle entry: the copy of the hook that runs inside Twitch's player worker,
// which is where playlists and segments are downloaded.
//
// build.mjs turns this into a string that the page bundle carries
// (__VU_WORKER_HOOK__) and prepends to the player worker's code, after a line
// that gives it the tab's id (see hook/page-only/worker-injection.js). It must never
// import anything from src/hook/page-only/ or src/ui/: tools/build.mjs checks that.
import './hook-core.js';
