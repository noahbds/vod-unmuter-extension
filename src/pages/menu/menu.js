// The extension's menu (popup.html). Each tab is its own module.
import './tab-bar.js';
import { loadSettings } from './settings-tab.js';
// Loads when its tab is shown
import './saved-audio-tab.js';
import { renderChannels } from './auto-save-tab.js';
import { showStatus } from './help-tab.js';
import { $, api } from '../page-parts/background-request.js';
import { askTwitchAccess, hasTwitchAccess } from '../../common/host-access.js';

// No access to twitch.tv (Firefox: refused or taken back): say so first.
hasTwitchAccess(api).then((ok) => {
  $('accessBanner').hidden = ok;
});
$('allowAccess').addEventListener('click', async () => {
  if (await askTwitchAccess(api)) location.reload();
});

loadSettings();
renderChannels();
showStatus();
