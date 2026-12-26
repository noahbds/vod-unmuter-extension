// Background: "Auto-save channels I follow". The list of followed channels is
// read in a Twitch tab (it needs the viewer's Twitch login, which only the
// page has: bridge.js → page-bridge.js → hook/page-only/follows-reader.js),
// kept in storage.local ("followedChannels": { logins, at, nextAt, error })
// and refreshed every few hours. Auto-save treats them like the hand-added.
import { api, log } from './background-state.js';
import { sendToTab, sendTo, TWITCH_TABS } from './work-tab.js';
import { ACTION_FOLLOWS, VU_STORAGE } from '../common/messages.js';
import { followedTaken, isPaused } from '../common/settings-defaults.js';
import { isTwitchLogin } from '../common/twitch-names.js';

/** How often the list is read again. */
const REFRESH_HOURS = 6;
/** How soon after a failed read. */
const RETRY_MINUTES = 30;
/** "Check now" re-reads the list, at most this often */
const FORCED_REFRESH_MINUTES = 5;
/** Past this, a tab is opened just to read it */
const MAX_AGE_HOURS = 24;

/** The stored list: { logins, at, nextAt, error }. */
export async function getFollowed() {
  const { followedChannels } = await api.storage.local.get({ followedChannels: null });
  return followedChannels || { logins: [], at: 0, error: null };
}

/**
 * Channels auto-save looks at: the hand-picked ones, then the followed ones,
 * except those left out in the menu (one added by hand is never left out).
 */
export function autoList(settings, followed) {
  const own = settings.autoChannels || [];
  if (!settings.autoFollowed || !followed) return own.slice();
  return [...new Set(own.concat(followedTaken(settings, followed.logins)))];
}

/** autoList without the paused channels: the ones to look at now. */
export const activeList = (settings, followed) => autoList(settings, followed).filter((c) => !isPaused(settings, c));

/** autoList with the stored settings and list. */
export async function currentAutoList() {
  const settings = await api.storage.sync.get({ autoChannels: [], autoFollowed: false, leftOut: [] });
  return autoList(settings, settings.autoFollowed ? await getFollowed() : null);
}

/**
 * Whether the list should be read again. With "Check now" (or turning the
 * option on): at once when the list is empty or the last read failed;
 * otherwise at most every few minutes.
 */
export function followedIsStale(followed, force) {
  const now = Date.now();
  if (now >= (followed.nextAt || 0)) return true;
  return (
    !!force &&
    (!!followed.error || !(followed.logins || []).length || now - (followed.at || 0) > FORCED_REFRESH_MINUTES * 6e4)
  );
}

/**
 * Stale, but not worth opening a Twitch tab for on its own: it's read when
 * a Twitch tab is there anyway (one the viewer has open, or ours, opened to
 * save), unless it's older than MAX_AGE_HOURS (or empty, or "Check now").
 */
export function followedNeedsTab(followed, force) {
  return !!force || !(followed.logins || []).length || Date.now() - (followed.at || 0) > MAX_AGE_HOURS * 36e5;
}

/**
 * Reads the list again in a Twitch tab (`target`: see work-tab.js pickTab).
 * Keeps the previous list when it can't be read (Twitch down, logged out for
 * a moment). Past 100 channels Twitch wants its own integrity token, which only a tab
 *   running Twitch's site has (not our robots.txt tab): ask another open Twitch
 *   tab, if any.
 */
export async function refreshFollowed(target) {
  const old = await getFollowed();
  let reply = await sendTo(target, { vu: VU_STORAGE, action: ACTION_FOLLOWS });
  if (target && target.tab && reply && reply.partial) {
    const tabs = (await api.tabs.query({ url: TWITCH_TABS }).catch(() => [])).filter(
      (t) => t.id !== target.tab.id && !/\/robots\.txt/.test(t.url || ''),
    );
    if (tabs.length) {
      log('info', 'channels you follow: more than 100, asking an open Twitch tab for the rest');
      const fromTab = await sendToTab(tabs[0].id, { vu: VU_STORAGE, action: ACTION_FOLLOWS });
      if (fromTab && Array.isArray(fromTab.logins) && fromTab.logins.length >= (reply.logins || []).length)
        reply = fromTab;
    }
  }
  const next =
    reply && Array.isArray(reply.logins)
      ? {
          logins: reply.logins.filter(isTwitchLogin),
          at: Date.now(),
          nextAt: Date.now() + (reply.partial ? RETRY_MINUTES * 6e4 : REFRESH_HOURS * 36e5),
          error: null,
          partial: !!reply.partial,
        }
      : {
          logins: old.logins || [],
          at: Date.now(),
          nextAt: Date.now() + RETRY_MINUTES * 6e4,
          error: (reply && reply.error) || 'the Twitch tab did not answer',
        };
  if (next.error)
    log(
      'warn',
      `channels you follow: could not read the list: ${next.error}${old.logins.length ? ` (kept the previous one: ${old.logins.length} channel(s))` : ''}`,
    );
  else
    log(
      'info',
      `channels you follow: ${next.logins.length}${next.partial ? ' (the 100 most recent: open a Twitch tab to read the rest)' : ''}`,
    );
  await api.storage.local.set({ followedChannels: next });
  return next;
}
