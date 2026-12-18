// First-run page: sets expectations (how long Twitch keeps the sound) and lets the
// user add auto-save channels right away.
import { bindChannelForm } from './channel-form.js';
import { canEncodeAac } from '../src/common/aac-config.js';
import { askTwitchAccess, hasTwitchAccess } from '../src/common/host-access.js';

const api = globalThis.browser || globalThis.chrome;
const $ = (id) => document.getElementById(id);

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
hasTwitchAccess(api).then((ok) => { $('accessBanner').hidden = ok; });
$('allowAccess').addEventListener('click', async () => {
  if (await askTwitchAccess(api)) $('accessBanner').hidden = true;
});
