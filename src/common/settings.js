// Shared by every part of the extension (hook, ui, bridge, background, popup).
// Pure: no state, no browser APIs.
//
// The settings, as stored in the extension's storage.sync, and their defaults.
export const DEFAULTS = Object.freeze({
  enabled: true, badge: true, recolor: true, saveAudio: true, saveMode: 'whole', keepDays: 60, saveQuality: 'high',
  maxStorageMB: 1000, autoOpenTab: true, autoFollowed: false, debug: false, notify: false, skipMuted: false, autoChannels: [],
});
// The ones the popup shows as controls, and a backup file may restore (the
// auto-save channels are handled on their own).
export const SETTING_KEYS = Object.keys(DEFAULTS).filter((k) => k !== 'autoChannels');
// A fresh copy of the defaults (autoChannels is an array: never share it).
export const defaultSettings = () => Object.assign({}, DEFAULTS, { autoChannels: [] });
