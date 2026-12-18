// Shared by the background and the extension's pages. Firefox treats a
// Manifest V3 extension's host permissions as optional: the user can refuse
// them. Without www.twitch.tv the extension doesn't run on Twitch at all, and
// can't even see its own Twitch tabs. So: check first, and ask.

/** The Twitch sites the extension needs. */
const TWITCH_ORIGINS = [
  'https://www.twitch.tv/*',
  'https://m.twitch.tv/*',
  'https://player.twitch.tv/*',
  'https://gql.twitch.tv/*',
];

/**
 * Whether the extension may run on Twitch. Firefox lets the user refuse it at
 * install or take it back later (about:addons, Permissions). A browser without
 * the permissions API granted it at install.
 */
export async function hasTwitchAccess(api) {
  try {
    return await api.permissions.contains({ origins: TWITCH_ORIGINS });
  } catch (e) {
    return true;
  }
}

/** Asks for Twitch access. Only from a click: Firefox requires one. */
export async function askTwitchAccess(api) {
  try {
    return await api.permissions.request({ origins: TWITCH_ORIGINS });
  } catch (e) {
    return false;
  }
}
