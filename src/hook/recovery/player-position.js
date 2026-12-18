// Hook module (page and player worker): see src/hook/hook-core.js. Pure:
// whether a part is ahead of the player, or behind it.

export const AHEAD_MIN_PLAY = 20; // seconds of playback before a new position counts
export const isBehind = (job, s) => !!job.behind && s.start + s.duration <= job.behind;
// Not worth saving now: behind the confirmed position, or behind where the
// player is right now (if you rewind, those parts are saved then).
export const notAhead = (job, s) => isBehind(job, s) || (job.position !== undefined && s.start + s.duration <= job.position);
export const POSITION_WAIT_MS = 15000; // "ahead of me" waits this long for the player's position
