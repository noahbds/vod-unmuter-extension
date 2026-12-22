// Background: when auto-save runs. The 20-minute alarm, the 2-minute look
// at streams live or just ended (stream-end-watch.js), and the 20-minute run
// when sleep held its alarm back.
import { autoSaveOn, DEFAULTS } from '../common/settings-defaults.js';
import { api, log } from './background-state.js';
import { WATCH_ALARM, WATCH_EVERY_MINUTES } from './stream-end-watch.js';

/** The 20-minute alarm. */
export const ALARM = 'vu-autosave';
/** How often auto-save runs. */
export const EVERY_MINUTES = 20;

/**
 * The 20-minute run, and the look at streams live or just ended
 * (stream-end-watch.js). Created at install and browser start only: re-creating an
 * alarm each time the worker wakes would push it back.
 */
export function schedule() {
  api.alarms.create(ALARM, { periodInMinutes: EVERY_MINUTES, delayInMinutes: 1 });
  api.alarms.create(WATCH_ALARM, { periodInMinutes: WATCH_EVERY_MINUTES, delayInMinutes: 1 });
}

/**
 * The 20-minute run, overdue. Firefox stops an alarm's countdown while the
 * computer sleeps (measured, 2026-12-16: due at 05:25, rang at 15:41, the
 * computer mostly asleep in between), so after a few short wakes the
 * 20-minute run may not have come for hours. The 2-minute look comes soon
 * after every wake: it starts the run when the last one is too old by the
 * clock. (A VOD whose save failed, e.g. a request cut by the computer
 * going to sleep, is tried again only by that run: stream-end-watch.js asks only
 * for new muting.)
 */
const OVERDUE_MS = (EVERY_MINUTES + 2) * 6e4;
/**
 * Twitch didn't answer for some channels in the last run (channel-vods.js
 * `listFails`): the next 2-minute look runs again, this many times in a row
 * at most, then the 20-minute run does.
 */
const LIST_RETRIES = 5;
/** The look that comes right after such a run isn't the next one. */
const LIST_RETRY_AFTER_MS = 6e4;
/**
 * Starts the overdue run (OVERDUE_MS), or the one for the channels Twitch
 * didn't answer for. `isRunning()`: a run is going; `run()`
 * starts one. The alarm's countdown starts again, so the held-back alarm
 * doesn't ring right after.
 */
export async function catchUp(isRunning, run) {
  if (isRunning()) return;
  const settings = await api.storage.sync.get(DEFAULTS);
  if (!autoSaveOn(settings)) return;
  const { autoState } = await api.storage.local.get({ autoState: null });
  const last = autoState && autoState.lastRun;
  if (!last || isRunning()) return;
  const since = Date.now() - last;
  const retry = autoState.listFails > 0 && autoState.listFails <= LIST_RETRIES && since >= LIST_RETRY_AFTER_MS;
  if (since < OVERDUE_MS && !retry) return;
  log(
    'info',
    retry
      ? 'auto-save: Twitch did not answer for some channels in the last run: running again now'
      : `auto-save: the ${EVERY_MINUTES}-minute run is overdue (last one ${Math.round(since / 6e4)} min ago, the browser's alarm held back by sleep): running it now`,
  );
  api.alarms.create(ALARM, { periodInMinutes: EVERY_MINUTES, delayInMinutes: EVERY_MINUTES });
  await run();
}
