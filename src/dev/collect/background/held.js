/**
 * Dev version (background, Dev page). What the extension holds at this
 * moment and no log says: its alarms, its run lock, the Twitch tabs.
 */
const TWITCH = ['https://www.twitch.tv/*', 'https://m.twitch.tv/*', 'https://player.twitch.tv/*'];
/** What the background holds now: alarms, storage, open Twitch tabs, bytes used. */
export async function heldState(api, session) {
  const [alarms, held, tabs, bytes] = await Promise.all([
    api.alarms.getAll().catch(() => []),
    session
      .get({
        autoBusyUntil: 0,
        autoTab: null,
        autoQueued: false,
        ownTab: null,
        compressTab: null,
        compressUntil: 0,
        menuUsedAt: 0,
      })
      .catch(() => ({})),
    api.tabs.query({ url: TWITCH }).catch(() => []),
    api.storage.local
      .get(null)
      .then((all) => Object.entries(all).map(([k, v]) => [k, (JSON.stringify(v) || '').length]))
      .catch(() => []),
  ]);
  return {
    at: Date.now(),
    alarms,
    held,
    tabs: tabs.map((t) => ({
      id: t.id,
      path: new URL(t.url || 'https://x/').pathname,
      active: t.active,
      status: t.status,
      discarded: !!t.discarded,
    })),
    bytes,
  };
}
