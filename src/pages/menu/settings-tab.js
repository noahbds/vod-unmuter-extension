// Popup: the Settings tab.
import { DEFAULTS, SETTING_KEYS } from '../../common/settings-defaults.js';
import { canEncodeAac } from '../../common/aac-config.js';
import { $, api, askBackground } from '../page-parts/background-request.js';
import { reloadSaved } from './saved-audio-tab.js';

const NUMBERS = ['keepDays', 'maxStorageMB'];
const QUALITY_HELP = {
  original: 'Lossless, 1.1–2.4 MB per muted minute',
  high: '96 kbps, ≈ 0.75 MB per muted minute',
  small: '64 kbps, ≈ 0.5 MB per muted minute',
};
const MODE_HELP = {
  whole: 'Every muted part, in the background',
  unplayed: 'Parts behind where you are are removed: rewinding may be muted',
};
const DOWNLOADS_HELP = {
  all: 'Every part Twitch still has, up to 10 MB each',
  small: 'Uses much less data, but misses sound that only big video files still have: often nearly half',
};

let settingsReady;
const settingsLoaded = new Promise((resolve) => {
  settingsReady = resolve;
});
/**
 * Shows the saved settings and saves each change. A changed number reloads
 * the saved list (old saves may be removed).
 */
export async function loadSettings() {
  const settings = await api.storage.sync.get(DEFAULTS);
  for (const key of SETTING_KEYS) {
    const el = $(key);
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = String(settings[key]);
    el.addEventListener('change', async () => {
      const value = el.type === 'checkbox' ? el.checked : NUMBERS.includes(key) ? Number(el.value) : el.value;
      await api.storage.sync.set({ [key]: value });
      if (el.hasAttribute('data-reload')) $('note').hidden = false;
      refreshDependents();
      if (NUMBERS.includes(key)) setTimeout(reloadSaved, 300);
      if (key === 'saveQuality' && value !== 'original')
        askBackground('compress', { quality: value }).then(reloadSaved);
    });
  }
  refreshDependents();
  settingsReady();
}

/**
 * No AAC encoder at all (neither WebCodecs nor the WebAssembly one, which
 * needs WebCodecs to decode AAC): High and Small can't be made there.
 */
let aac = true;
// High and Small can't be made here: use Original, and say why.
(async () => {
  aac = await canEncodeAac();
  await settingsLoaded;
  if (!aac) {
    for (const o of $('saveQuality').options) {
      if (o.value === 'original') continue;
      o.textContent += ' (not in this browser)';
      o.disabled = true;
    }
    if ($('saveQuality').value !== 'original') {
      $('saveQuality').value = 'original';
      await api.storage.sync.set({ saveQuality: 'original' });
    }
  }
  refreshDependents();
})();

/** Greys out the settings that need "Save audio" when it's off. */
function refreshDependents() {
  const on = $('saveAudio').checked;
  document.querySelectorAll('[data-needs="saveAudio"]').forEach((row) => {
    row.classList.toggle('off', !on);
    row.querySelectorAll('select, input, button').forEach((s) => {
      s.disabled = !on;
    });
  });
  document.querySelectorAll('[data-off="saveAudio"]').forEach((x) => {
    x.hidden = on;
  });
  document.querySelectorAll('[data-only="saveAudio"]').forEach((x) => {
    x.hidden = !on;
  });
  $('autoDownloadsHelp').textContent = DOWNLOADS_HELP[$('autoDownloads').value];
  $('saveModeHelp').textContent = MODE_HELP[$('saveMode').value];
  $('saveQualityHelp').textContent = !aac
    ? "Lossless (this browser can't compress), 1.1–2.4 MB per muted minute"
    : QUALITY_HELP[$('saveQuality').value];
}
