// The extension's menu (popup.html). Each tab is its own module.
import './tabs.js';
import { loadSettings } from './settings.js';
import { loadSaved } from './saved-list.js';
import { renderChannels } from './channels.js';
import { showStatus } from './status.js';

loadSettings();
loadSaved();
renderChannels();
showStatus();
