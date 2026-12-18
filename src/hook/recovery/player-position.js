// Pure: whether a part is ahead of the player, or behind it.

/** Seconds of playback before a new position counts */
export const AHEAD_MIN_PLAY = 20;
/** Whether a part ends before the confirmed position (`job.behind`). */
export const isBehind = (job, s) => !!job.behind && s.start + s.duration <= job.behind;
/**
 * Not worth saving now: behind the confirmed position, or behind where the
 * player is right now (if you rewind, those parts are saved then).
 */
export const notAhead = (job, s) =>
  isBehind(job, s) || (job.position !== undefined && s.start + s.duration <= job.position);
/** "ahead of me" waits this long for the player's position */
export const POSITION_WAIT_MS = 15000;
