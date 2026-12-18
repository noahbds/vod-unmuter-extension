// Popup: what every section uses.
import { VU_MENU } from '../src/common/messages.js';
export const api = globalThis.browser || globalThis.chrome;
export const $ = (id) => document.getElementById(id);
// "just now", "5 min ago", "3 h ago", "2 days ago".
export const ago = (t) => {
  const m = Math.round((Date.now() - t) / 6e4);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
// The backup page is on twitch.tv, where saved audio is stored.
export const BACKUP_URL = 'https://www.twitch.tv/robots.txt#vod-unmuter-backup';

// Saved audio lives in twitch.tv's own storage: the background passes these
// requests to a Twitch tab. `open`: with none open, open a small one in the
// background for it (see background/menu-requests.js); otherwise answer
// { noTab }. `action`: list, delete, pin, compress, diag.
export async function ask(action, extra, open = true) {
  try {
    const reply = await api.runtime.sendMessage({ vu: VU_MENU, open, request: Object.assign({ action }, extra || {}) });
    return reply || { error: true };
  } catch (e) { return { error: true }; }
}
