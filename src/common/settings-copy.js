// Shared by bridge.js and the extension's pages. A copy of the settings kept
// in www.twitch.tv's localStorage: the extension's own storage is deleted
// with the extension, while saved audio (twitch.tv's storage) stays. After a
// reinstall, auto-save was then off without a word (seen 2026-12-18: 3 days).
//   localStorage "vod-unmuter-settings": { install, settings, autoChannels }
//   storage.local "installId": which install wrote the copy
//   storage.local "oldSettings": an earlier install's, offered in the menu and
//     the welcome page (pages/page-parts/old-settings.js); false: answered
import { autoSaveOn, cleanSettings, defaultSettings } from './settings-defaults.js';
import { isTwitchLogin } from './twitch-names.js';

/** Its key in twitch.tv's localStorage. */
export const COPY_KEY = 'vod-unmuter-settings';

/**
 * Settings and channels from outside the menu, checked: { settings,
 * autoChannels }. Any script on twitch.tv can write the copy.
 */
export function cleanCopy(copy) {
  const c = copy && typeof copy === 'object' ? copy : {};
  const logins = (Array.isArray(c.autoChannels) ? c.autoChannels : [])
    .map((x) => String(x || '').toLowerCase())
    .filter(isTwitchLogin);
  return { settings: cleanSettings(c.settings), autoChannels: [...new Set(logins)] };
}

/** All the settings in a fixed order, to compare two sets of them. */
const asText = ({ settings, autoChannels }) => {
  const all = Object.assign(defaultSettings(), settings, { autoChannels: [...autoChannels].sort() });
  return JSON.stringify(Object.keys(all).map((k) => all[k]));
};
/** Whether two sets of settings say the same. */
export const sameSettings = (a, b) => asText(a) === asText(b);

/** Whether auto-save was on with these. */
export const hadAutoSave = ({ settings, autoChannels }) =>
  autoSaveOn(Object.assign(defaultSettings(), settings, { autoChannels }));

/**
 * Updates the copy with the settings now stored (`settings`: storage.sync's).
 * A copy from another install that says something else is kept aside first, to
 * be offered, once per install.
 */
export async function keepSettingsCopy(api, storage, settings) {
  const now = cleanCopy({ settings, autoChannels: settings.autoChannels });
  let { installId } = await api.storage.local.get({ installId: '' });
  if (!installId) {
    installId = Math.random().toString(36).slice(2);
    await api.storage.local.set({ installId });
  }
  let copy = null;
  try {
    copy = JSON.parse(storage.getItem(COPY_KEY));
  } catch (e) {}
  if (copy && copy.install !== installId) {
    const old = cleanCopy(copy);
    const { oldSettings } = await api.storage.local.get({ oldSettings: null });
    if (oldSettings === null && !sameSettings(old, now) && !sameSettings(old, cleanCopy(null)))
      await api.storage.local.set({ oldSettings: old });
  }
  storage.setItem(COPY_KEY, JSON.stringify(Object.assign({ install: installId }, now)));
}
