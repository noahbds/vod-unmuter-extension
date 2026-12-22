// First-run page: sets expectations (how long Twitch keeps the sound) and lets the
// user add auto-save channels right away.
import { bindChannelForm } from '../page-parts/channel-input.js';
import { canEncodeAac } from '../../common/aac-config.js';
import { askTwitchAccess, hasTwitchAccess } from '../../common/host-access.js';
import { offerOldSettings } from '../page-parts/old-settings.js';

/** The extension API (browser in Firefox, chrome in Chrome). */
const api = globalThis.browser || globalThis.chrome;
/** The element with this id. */
const $ = (id) => document.getElementById(id);

/** Shows the auto-save channels. */
async function showChannels() {
  const { autoChannels } = await api.storage.sync.get({ autoChannels: [] });
  $('channels').textContent = autoChannels.length ? `Auto-saving: ${autoChannels.join(', ')}` : 'No channels yet.';
}

bindChannelForm({
  api,
  form: $('addChannel'),
  input: $('channelInput'),
  error: $('channelError'),
  onAdded: showChannels,
});

(async () => {
  $('firefoxNote').hidden = await canEncodeAac();
})();
showChannels();
// Settings of an earlier install, found on twitch.tv.
offerOldSettings({
  api,
  box: $('oldSettings'),
  text: $('oldSettingsText'),
  restore: $('restoreSettings'),
  dismiss: $('dismissSettings'),
  onRestored: showChannels,
});
hasTwitchAccess(api).then((ok) => {
  $('accessBanner').hidden = ok;
});
$('allowAccess').addEventListener('click', async () => {
  if (await askTwitchAccess(api)) $('accessBanner').hidden = true;
});
