// The extension's menu (popup.html). Each tab is its own module.
import './tabs.js';
import { loadSettings } from './settings.js';
import './saved-list.js'; // loads when its tab is shown
import { renderChannels } from './channels.js';
import { showStatus } from './status.js';
import { $, api } from './shared.js';
import { askTwitchAccess, hasTwitchAccess } from '../src/common/host-access.js';

// No access to twitch.tv (Firefox: refused or taken back): say so first.
hasTwitchAccess(api).then((ok) => { $('accessBanner').hidden = ok; });
$('allowAccess').addEventListener('click', async () => {
  if (await askTwitchAccess(api)) location.reload();
});

loadSettings();
renderChannels();
showStatus();
