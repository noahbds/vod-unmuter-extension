// The hook's core: runs in the page AND in Twitch's player worker.
//
// Importing this file installs the hook in `scope` (see shared/scope.js):
// the modules below hook `fetch`, open the BroadcastChannel and so on when
// they load. build.mjs wraps each bundle in a guard, so a page or worker that
// already has the hook (`__vodUnmuterHooked`) doesn't run it a second time.
//
// Each module is loaded after the ones it imports.
import { scope } from '../shared/scope.js';
import '../shared/constants.js';
import { renditions } from '../shared/state.js';
import '../shared/logger.js';
import { extractAudio, scanTs, spliceAudio } from '../media/transport-stream.js';
import { muxAdts, packetsToAdts, splitAdts } from '../media/adts-muxer.js';
import '../media/aac-support.js';
import { adtsToMp4Audio, extractMp4Audio, mp4AudioToAdts, readMp4Init, spliceMp4Audio } from '../media/fragmented-mp4.js';
import '../storage/client.js';
import '../storage/dev-log.js';
import '../storage/gone-cache.js';
import { listSaved, loadRecord, recordToAudio, recordToFrames } from '../storage/saved-audio.js';
import '../recovery/probe-resolver.js';
import { jobs } from '../recovery/recovery-state.js';
import '../recovery/ui-report.js';
import '../recovery/scan-scheduler.js';
import '../recovery/packing.js';
import '../recovery/save-jobs.js';
import '../recovery/compress-jobs.js';
import { allRequestStats } from '../recovery/request-stats.js';
import '../player/playlist-handler.js';
import '../player/channel-handler.js';
import '../player/segment-handler.js';
import '../dev/hook-tools.js'; // dev version only: empty in the release build (build.mjs)

scope.__vodUnmuterDebug = { jobs, renditions, requestStats: allRequestStats, scanTs, extractAudio, spliceAudio, readMp4Init, extractMp4Audio, spliceMp4Audio, mp4AudioToAdts, adtsToMp4Audio, recordToFrames, listSaved, loadRecord, recordToAudio, muxAdts, splitAdts, packetsToAdts };
