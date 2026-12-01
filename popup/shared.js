// Popup: what every section uses.
export const api = globalThis.browser || globalThis.chrome;
export const $ = (id) => document.getElementById(id);
export const BACKUP_URL = 'https://www.twitch.tv/robots.txt#vod-unmuter-backup';

// Saved audio lives in twitch.tv's own storage, so ask an open Twitch tab.
// Saved audio is kept per site: it lives on www.twitch.tv.
export async function ask(action, vodKey, extra) {
  const tabs = await api.tabs.query({ url: ['https://www.twitch.tv/*'] });
  if (!tabs.length) return { noTab: true };
  tabs.sort((a, b) => b.active - a.active);
  for (const tab of tabs) {
    try {
      const reply = await api.tabs.sendMessage(tab.id, Object.assign({ vu: 'storage', action, vodKey }, extra || {}), { frameId: 0 });
      if (reply && !reply.error) return reply;
    } catch (e) { /* tab not ready: try the next one */ }
  }
  return { error: true };
}
