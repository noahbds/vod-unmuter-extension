// Dev version only: sends every log line to the persistent log
// (dev/collect/store-worker/dev-db.js), a few at a time. Lines logged before the settings
// arrive are held (at most HOLD) until they say whether this is the dev
// version (channel-handler.js calls devSink.flush then): then sent, or
// dropped and nothing more is held. No timer runs while waiting.

import { BUILD } from '../../../common/build-id.js';
import { scope } from '../../../common/global-scope.js';
import { devSink, settings } from '../../../hook/base/hook-state.js';
import { callStore } from '../../../hook/saved-audio/store-client.js';

/** Lines kept waiting before the settings arrive */
const HOLD = 400;
const FLUSH_MS = 1500;
/** Lines: sent at once (a check traces thousands of requests) */
const FLUSH_AT = 300;
let queue = [];
let timer = null;

/** The extension's settings have arrived (bridge.js sends the version) */
const known = () => !!settings.version;

/** Whether the dev log wants lines: Dev mode on, or settings not known yet. */
export function devWanted() {
  return !!settings.dev || !known();
}

/**
 * Writes the lines waiting, unless the settings are still awaited (then they
 * are sent when they arrive). Each line gets the version of the page's own
 * code, not the extension's: an update leaves open tabs as they are.
 */
function flush() {
  timer = null;
  if (!queue.length) return;
  if (!known()) return;
  const lines = queue;
  queue = [];
  if (!settings.dev) return;
  for (const l of lines) l.ver = BUILD || settings.version;
  callStore('devLogAdd', [lines]).catch(() => {});
}

/** (dev/collect/hook/hook-tools.js) */
devSink.add = (line) => {
  if (known() && !settings.dev) {
    queue = [];
    return;
  }
  queue.push(
    Object.assign({ tab: scope.__vodUnmuterTab || '' }, line, devSink.faults && devSink.faults() ? { fault: 1 } : null),
  );
  if (!known()) {
    if (queue.length > HOLD) queue.splice(0, queue.length - HOLD);
    return;
  }
  if (queue.length >= FLUSH_AT) {
    devSink.flush();
    return;
  }
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
};
devSink.wanted = devWanted;
/** Right away (tests, and before the auto-save tab closes). */
devSink.flush = () => {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  flush();
};
/** Drops the lines waiting to be written. */
devSink.clear = () => {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  queue = [];
};
