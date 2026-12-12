// Background, dev version only: the release build replaces it with an empty
// one (build.mjs). Crashes of the background's own code, the mark on the
// toolbar icon for new serious problems, and the end of the failure switches.
//
// storage.local: devAlerts { key: { at, kind, text, vod } } (from the page
// through bridge.js, or from here), devAlertsSeen (when the Dev page was last
// opened), devAlertsOff (the Dev page's switch), devFaults { busy, slow,
// silent, full, until } (set by the Dev page).
import { api, devRun, devTrace, isDevMode, log } from '../extension/state.js';
import { badgeHooks, refreshBadge } from '../extension/results.js';
import { relayHooks } from '../extension/menu-relay.js';
import { pickTab, send, TWITCH_TABS } from '../extension/tabs.js';
import { ACTION_DEV, ACTION_DEVLOG, ACTION_DEVLOG_CLEAR, ACTION_DEVTRACE, VU_STORAGE } from '../common/protocol.js';
import { crashOf } from './crash.js';

globalThis.__vuDevMark = 'vod-unmuter dev tools';
const FAULTS_ALARM = 'vu-dev-faults';

async function note(error, ev) {
  const c = crashOf(error, ev);
  if (!c || !isDevMode()) return;
  log('error', `crash: ${c.message}`);
  devTrace('crash', `crash: ${c.message}`, c);
  const { devAlerts } = await api.storage.local.get({ devAlerts: {} });
  const key = `crash ${c.message.slice(0, 120)}`;
  if (!devAlerts[key]) await api.storage.local.set({ devAlerts: Object.assign(devAlerts, { [key]: { at: Date.now(), kind: 'crash', text: `crash: ${c.message}`, vod: '' } }) });
}
if (globalThis.addEventListener) {
  globalThis.addEventListener('error', (ev) => { note(ev.error, ev).catch(() => {}); });
  globalThis.addEventListener('unhandledrejection', (ev) => { note(ev.reason, null).catch(() => {}); });
}

badgeHooks.dev = async () => {
  if (!isDevMode()) return null;
  const { devAlerts, devAlertsSeen, devAlertsOff } = await api.storage.local.get({ devAlerts: {}, devAlertsSeen: 0, devAlertsOff: false });
  const fresh = devAlertsOff ? [] : Object.values(devAlerts || {}).filter((a) => a.at > devAlertsSeen);
  return fresh.length ? { text: '!', title: `VOD Unmuter (dev): ${fresh.length} new problem(s), see the Dev page: ${fresh[fresh.length - 1].text}`.slice(0, 250) } : null;
};

// The Dev page's requests: a Twitch tab whose page runs this code. Reloading
// the extension leaves the tabs already open with the old page code (Firefox
// only renews their bridge.js), and another install of the extension may have
// got there first: both answer "unknown request", or leave things out.
const current = new Set(); // tabs known to be right (a tab's page can only get newer)
const HELLO_MS = 5000;
async function isCurrent(tab) {
  if (current.has(tab.id)) return true;
  const hello = { vu: VU_STORAGE, action: ACTION_DEV, dev: { act: 'hello' } };
  for (let i = 0; i < 2; i++) {
    const asked = tab.status === 'loading' ? send(tab.id, hello) : api.tabs.sendMessage(tab.id, hello, { frameId: 0 }).catch(() => null);
    const r = await Promise.race([asked, new Promise((ok) => setTimeout(() => ok(null), tab.status === 'loading' ? 4 * HELLO_MS : HELLO_MS))]);
    if (r && r.ok) { current.add(tab.id); return true; }
    if (!r || r.error !== 'unavailable') return false;
    await new Promise((ok) => setTimeout(ok, 700)); // (a page just loaded: its settings are on their way)
  }
  return false;
}
relayHooks.dev = async (request, picked, open) => {
  if (![ACTION_DEV, ACTION_DEVLOG, ACTION_DEVLOG_CLEAR, ACTION_DEVTRACE].includes(request.action) || !picked || picked.noAccess) return picked;
  if (await isCurrent(picked.tab)) return picked;
  for (const tab of await api.tabs.query({ url: TWITCH_TABS }).catch(() => [])) if (tab.id !== picked.tab.id && await isCurrent(tab)) return { tab, opened: false };
  if (!open) return { oldPage: true };
  const own = await pickTab({ open: true, fresh: true }); // our own tab: always this code, unless another install is there
  return own && own.tab && await isCurrent(own.tab) ? own : { oldPage: true };
};
api.tabs.onRemoved.addListener((id) => current.delete(id));

const endFaults = () => api.storage.local.set({ devFaults: null });
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.devAlerts || changes.devAlertsSeen || changes.devAlertsOff) refreshBadge();
  if (!changes.devFaults) return;
  const f = changes.devFaults.newValue;
  const on = f ? ['busy', 'slow', 'silent', 'full'].filter((k) => f[k]) : [];
  devRun({ at: Date.now(), kind: 'failure switches', reason: on.length ? `on: ${on.join(', ')}` : 'off' });
  if (on.length) api.alarms.create(FAULTS_ALARM, { when: f.until });
});
api.alarms.onAlarm.addListener((alarm) => { if (alarm && alarm.name === FAULTS_ALARM) endFaults(); });
