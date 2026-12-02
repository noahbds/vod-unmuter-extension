// Shared by the background, the popup and the welcome page.
//
// Firefox treats a Manifest V3 extension's host permissions as optional: the
// user can refuse them at install or take them back later (about:addons,
// Permissions). Without www.twitch.tv the extension's scripts don't run on
// Twitch at all, and it can't even see its own Twitch tabs. So: check first,
// and ask (only from a click: Firefox requires one).
export const TWITCH_ORIGINS = ['https://www.twitch.tv/*', 'https://m.twitch.tv/*', 'https://player.twitch.tv/*', 'https://gql.twitch.tv/*'];

export async function hasTwitchAccess(api) {
  try { return await api.permissions.contains({ origins: TWITCH_ORIGINS }); } catch (e) { return true; } // no API: granted at install
}

export async function askTwitchAccess(api) {
  try { return await api.permissions.request({ origins: TWITCH_ORIGINS }); } catch (e) { return false; }
}
