// Hook module (page and player worker): see src/hook/hook-core.js.
//
// Dev version only: sends every log line to the persistent log
// (dev/collect/store-worker/dev-db.js), a few at a time. Lines logged before the settings
// arrive are held (at most HOLD) until they say whether this is the dev
// version (channel-handler.js calls devSink.flush then): then sent, or
// dropped and nothing more is held. No timer runs while waiting.

import { BUILD } from '../../../common/build-id.js';
import { scope } from '../../../hook/base/global-scope.js';
import { devSink, settings } from '../../../hook/base/hook-state.js';
import { callStore } from '../../../hook/saved-audio/store-client.js';

const HOLD = 400;          // lines kept waiting before the settings arrive
const FLUSH_MS = 1500;
const FLUSH_AT = 300;      // lines: sent at once (a check traces thousands of requests)
let queue = [];
let timer = null;

const known = () => !!settings.version; // the extension's settings have arrived (bridge.js sends the version)

export function devWanted() { return !!settings.dev || !known(); }

function flush() {
  timer = null;
  if (!queue.length) return;
  if (!known()) return; // still waiting for the settings: sent when they arrive
  const lines = queue;
  queue = [];
  if (!settings.dev) return;
  for (const l of lines) l.ver = BUILD || settings.version; // (the page's own code, not the extension's: an update leaves open tabs as they are)
  callStore('devLogAdd', [lines]).catch(() => {});
}

devSink.add = (line) => {
  if (known() && !settings.dev) { queue = []; return; }
  queue.push(Object.assign({ tab: scope.__vodUnmuterTab || '' }, line, devSink.faults && devSink.faults() ? { fault: 1 } : null)); // (dev/collect/hook/hook-tools.js)
  if (!known()) { if (queue.length > HOLD) queue.splice(0, queue.length - HOLD); return; }
  if (queue.length >= FLUSH_AT) { devSink.flush(); return; }
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
};
devSink.wanted = devWanted;
// Right away (tests, and before the auto-save tab closes).
devSink.flush = () => { if (timer) { clearTimeout(timer); timer = null; } flush(); };
devSink.clear = () => { if (timer) { clearTimeout(timer); timer = null; } queue = []; };
