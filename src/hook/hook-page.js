// Bundle entry: dist/*/hook.js. Runs in the page's own JavaScript world
// (MAIN) at document_start: the same core as the player worker (in case the
// player ever runs without a worker), plus the page-only modules in
// src/hook/page-only/. How it works is written below the imports.
import './page-only/tab-id.js';
import './hook-core.js';
import './page-only/backup-relay.js';
import './page-only/auto-save-runner.js';
import { hookPlayerWorkers } from './page-only/worker-injection.js';
import { startPageBridge } from './page-only/page-bridge.js';
import { startStoreRelay } from './page-only/store-relay.js';
// Dev version only: empty in the release build (build.mjs).
import '../dev/collect/page/page-tools.js';

// How it works:
//  1. When Twitch loads a VOD playlist, every muted segment ("123-muted.ts")
//     is rewritten to the original file name ("123.ts"). The playlist is
//     returned right away, so the video starts with no delay.
//  2. When the player downloads one of those segments, the hook tries, in
//     order:
//       a. the original file in the quality being watched ("123.ts", then
//          Twitch's backup "123-unmuted.ts");
//       b. a copy of the sound saved earlier on this computer (see 4.);
//       c. the original file in ANOTHER quality (Twitch keeps one copy per
//          quality and deletes them separately). Only its audio is used: it is
//          spliced into the muted segment of the quality being watched, so the
//          video quality never changes;
//       d. the muted file, so playback never breaks.
//  3. In the background it checks every muted segment so the on-screen UI
//     (ui.js) can show how many were unmuted, via a BroadcastChannel.
//  4. Twitch deletes the originals, minutes to weeks after a stream. While they
//     still exist, the hook saves just their sound (about 200 KB per 10 s) in
//     the browser's storage for twitch.tv (IndexedDB, through a storage
//     worker: src/store-worker/), so the VOD stays unmuted after Twitch deletes them.
//     It stays there when the extension is removed or reinstalled.

// The player worker's copy (hook-worker.js, built by build.mjs), with this
// tab's id in front.
hookPlayerWorkers('self.__vodUnmuterTab = ' + JSON.stringify(globalThis.__vodUnmuterTab) + ';\n' + __VU_WORKER_HOOK__);
startStoreRelay();
startPageBridge();
