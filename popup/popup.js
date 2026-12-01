// The extension's menu (popup.html). Each tab is its own module.
import './tabs.js';
import { loadSettings } from './settings.js';
import './saved-list.js'; // loads when its tab is shown
import { renderChannels } from './channels.js';
import { showStatus } from './status.js';

loadSettings();
renderChannels();
showStatus();
