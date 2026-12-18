// UI (page MAIN world, in ui.js): reads Twitch's page: which VOD is open, its
// title, its player.

/** The VOD open in this page (its number), from the address; null if none. */
export function currentVodId(loc) {
  const l = loc || (typeof location !== 'undefined' ? location : null);
  if (!l) return null;
  const m = String(l.pathname || '').match(/\/videos?\/(\d+)/);
  if (m) return m[1];
  const v = new URLSearchParams(l.search || '').get('video');
  return v ? v.replace(/^v/, '') : null;
}

/**
 * Cleans document.title on a Twitch VOD page ("Stream Title - channel - Twitch"
 * or "channel - Stream Title - Twitch") for the saved-audio list.
 */
export function cleanVodTitle(rawTitle) {
  const t = String(rawTitle || '')
    .replace(/\s*-\s*Twitch\s*$/i, '')
    .trim();
  return t && t.toLowerCase() !== 'twitch' ? t : '';
}

/** Twitch's video player on this page (the one with a seek bar, if several). */
export function findPlayer() {
  const players = document.querySelectorAll('[data-a-target="video-player"]');
  for (const p of players) if (p.querySelector('.seekbar-bar')) return p;
  return players[0] || null;
}
