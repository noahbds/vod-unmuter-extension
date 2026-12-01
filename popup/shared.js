// Popup: what every section uses.
export const api = globalThis.browser || globalThis.chrome;
export const $ = (id) => document.getElementById(id);
// The backup page is on twitch.tv, where saved audio is stored.
export const BACKUP_URL = 'https://www.twitch.tv/robots.txt#vod-unmuter-backup';

// Saved audio lives in twitch.tv's own storage: the background passes these
// requests to a Twitch tab. `open`: with none open, open a small one in the
// background for it (see extension/menu-relay.js); otherwise answer
// { noTab }. `action`: list, delete, pin, compress, diag.
export async function ask(action, extra, open = true) {
  try {
    const reply = await api.runtime.sendMessage({ vu: 'menu', open, request: Object.assign({ action }, extra || {}) });
    return reply || { error: true };
  } catch (e) { return { error: true }; }
}
