// The hook's core: runs in the page AND in Twitch's player worker.
//
// Importing this file installs the hook in `scope` (see common/global-scope.js):
// the modules below hook `fetch`, open the BroadcastChannel and so on when
// they load. build.mjs wraps each bundle in a guard, so a page or worker that
// already has the hook (`__vodUnmuterHooked`) doesn't run it a second time.
//
// Each module is loaded after the ones it imports.
import { scope } from '../common/global-scope.js';
import './base/log-names.js';
import './base/per-vod-notes.js';
import { renditions } from './base/hook-state.js';
import './base/hook-log.js';
import { extractAudio, scanTs, spliceAudio } from '../media/transport-stream.js';
import { muxAdts, packetsToAdts, splitAdts } from '../media/adts-muxer.js';
import './base/aac-support.js';
import { extractMp4Audio, readMp4Init } from '../media/mp4-read.js';
import { spliceMp4Audio } from '../media/mp4-write.js';
import { adtsToMp4Audio, mp4AudioToAdts } from '../media/mp4-adts.js';
import './saved-audio/store-client.js';
import '../dev/collect/hook/dev-log.js';
import './saved-audio/deleted-files.js';
import { listSaved, loadRecord, recordToAudio, recordToFrames } from './saved-audio/saved-parts.js';
import './recovery/request-limits.js';
import './recovery/refused-kinds.js';
import './recovery/quality-order.js';
import './recovery/sound-sources.js';
import { jobs } from './recovery/recovery-state.js';
import './recovery/ui-updates.js';
import './recovery/check-order.js';
import './recovery/part-packing.js';
import './recovery/neighbour-frames.js';
import './recovery/save-parts.js';
import './recovery/compress-requests.js';
import './player/ssai-unwrap.js';
import { allRequestStats } from '../dev/collect/hook/request-stats.js';
import './player/playlists.js';
import './player/worker-messages.js';
import './player/segments.js';
import '../dev/collect/hook/hook-tools.js'; // dev version only: empty in the release build (build.mjs)

scope.__vodUnmuterDebug = { jobs, renditions, requestStats: allRequestStats, scanTs, extractAudio, spliceAudio, readMp4Init, extractMp4Audio, spliceMp4Audio, mp4AudioToAdts, adtsToMp4Audio, recordToFrames, listSaved, loadRecord, recordToAudio, muxAdts, splitAdts, packetsToAdts };
