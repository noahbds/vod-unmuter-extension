// Background: "Auto-save channels I follow". The list of followed channels is
// read in a Twitch page (it needs the viewer's Twitch login, which only the
// page has: bridge.js → page-bridge.js → page/auto-save.js) and kept in
// storage.local ("followedChannels": { logins, at, nextAt, error }),
// refreshed every few hours. Auto-save then treats those channels like the
// ones added by hand.
import { api, log } from './state.js';
import { send, sendTo } from './tabs.js';

const REFRESH_HOURS = 6;
const RETRY_MINUTES = 30;         // after a failed read
const FORCED_REFRESH_MINUTES = 5; // "Check now" re-reads the list, at most this often

export async function getFollowed() {
  const { followedChannels } = await api.storage.local.get({ followedChannels: null });
  return followedChannels || { logins: [], at: 0, error: null };
}

// Channels auto-save looks at: the hand-picked ones, then the followed ones.
export function autoList(settings, followed) {
  const own = settings.autoChannels || [];
  if (!settings.autoFollowed || !followed) return own.slice();
  return [...new Set(own.concat(followed.logins || []))];
}

export async function currentAutoList() {
  const settings = await api.storage.sync.get({ autoChannels: [], autoFollowed: false });
  return autoList(settings, settings.autoFollowed ? await getFollowed() : null);
}

export function followedIsStale(followed, force) {
  const now = Date.now();
  if (now >= (followed.nextAt || 0)) return true;
  // "Check now" (or turning the option on): read again at once when the list
  // is empty or the last read failed; otherwise at most every few minutes.
  return !!force && (!!followed.error || !(followed.logins || []).length || now - (followed.at || 0) > FORCED_REFRESH_MINUTES * 6e4);
}

// Reads the list again in a Twitch page (`target`: see tabs.js pickTarget).
// Keeps the previous list when it can't be read (Twitch down, logged out for
// a moment).
export async function refreshFollowed(target) {
  const old = await getFollowed();
  let reply = await sendTo(target, { vu: 'storage', action: 'follows' }, 70000);
  // The hidden page may not see Twitch's login cookie (a frame, not a tab):
  // ask an open Twitch tab instead, if there is one.
  if (target && target.host && reply && reply.loggedOut) {
    const tabs = await api.tabs.query({ url: ['https://www.twitch.tv/*'] }).catch(() => []);
    if (tabs.length) {
      log('info', 'channels you follow: the hidden Twitch page is not logged in, asking an open Twitch tab');
      reply = (await send(tabs[0].id, { vu: 'storage', action: 'follows' })) || reply;
    }
  }
  const next = reply && Array.isArray(reply.logins)
    ? { logins: reply.logins.filter((l) => /^[a-z0-9_]{2,25}$/.test(l)), at: Date.now(), nextAt: Date.now() + REFRESH_HOURS * 36e5, error: null }
    : { logins: old.logins || [], at: Date.now(), nextAt: Date.now() + RETRY_MINUTES * 6e4, error: (reply && reply.error) || 'the Twitch tab did not answer' };
  if (next.error) log('warn', `channels you follow: could not read the list: ${next.error}${old.logins.length ? ` (kept the previous one: ${old.logins.length} channel(s))` : ''}`);
  else log('info', `channels you follow: ${next.logins.length}`);
  await api.storage.local.set({ followedChannels: next });
  return next;
}
