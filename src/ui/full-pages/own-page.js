// UI (page MAIN world, in ui.js): what the extension's full pages share.

/**
 * The extension's own full pages: twitch.tv/robots.txt with `hash` (e.g.
 * "#vod-unmuter-work"), in the top window.
 */
export function isOwnPage(hash, loc) {
  const l = loc || (typeof location !== 'undefined' ? location : null);
  return !!(
    l &&
    l.hostname === 'www.twitch.tv' &&
    l.pathname === '/robots.txt' &&
    String(l.hash || '').startsWith(hash) &&
    typeof window !== 'undefined' &&
    window === window.top
  );
}
