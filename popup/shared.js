// Popup: what every section uses.
export const api = globalThis.browser || globalThis.chrome;
export const $ = (id) => document.getElementById(id);
export const BACKUP_URL = api.runtime.getURL('popup/backup.html');

// Tells the open Twitch tabs what changed in saved audio (deleted, pinned,
// imported): their hook updates its VODs (see player/channel-handler.js).
export async function tellTabs(messages) {
  if (!messages.length) return;
  const tabs = await api.tabs.query({ url: ['https://www.twitch.tv/*'] }).catch(() => []);
  for (const tab of tabs) api.tabs.sendMessage(tab.id, { vu: 'savedChanged', messages }, { frameId: 0 }).catch(() => {});
}

// What only a Twitch page can do (compress saved audio with its encoder,
// the player's diagnostic report): ask an open www.twitch.tv tab.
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
