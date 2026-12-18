// Background, dev version only (imported by background-tools.js, which the
// release build empties): exports made by themselves, once a day and on a
// serious problem, with the Dev page's own code; the last few are kept in the
// extension's own database (src/pages/dev/data/library.js). No tab is opened for it:
// without a Twitch tab they have the background's part, and say so.
import { api, isDevMode, log } from '../../../background/background-state.js';
import { askTwitchTab } from '../../../background/menu-requests.js';
import { liveReader, loadLive, useAsk } from '../../../pages/dev/data/data.js';
import { filesOfExport, gather } from '../../../pages/dev/data/gather.js';
import { keep } from '../../../pages/dev/data/library.js';
import { makeZip } from '../../../pages/dev/kit/zip.js';

// storage.local devAutoExport: { daily, problem } (false: off), devAutoLast { at }.

const ALARM = 'vu-dev-export',
  DAY_MIN = 24 * 60,
  EVERY_MS = 6 * 36e5,
  SETTLE_MS = 20000;
useAsk((action, extra) =>
  askTwitchTab(Object.assign({ action, quiet: true }, extra), false).catch(() => ({ error: true })),
);

let busy = false;
/**
 * Makes an export by itself (kind 'daily' or 'problem', at most one problem
 * export every EVERY_MS), unless turned off for that kind.
 */
export async function autoExport(kind, why) {
  if (busy || !isDevMode()) return;
  const { devAutoExport, devAutoLast } = await api.storage.local.get({ devAutoExport: {}, devAutoLast: { at: 0 } });
  if (devAutoExport[kind] === false || (kind === 'problem' && Date.now() - devAutoLast.at < EVERY_MS)) return;
  busy = true;
  try {
    await api.storage.local.set({ devAutoLast: { at: Date.now() } });
    const d = await loadLive(),
      files = filesOfExport(d, await gather(d, liveReader(d)), {
        note: kind === 'daily' ? '' : `Made by itself: ${why}`,
        notes: d.notes,
      });
    await keep({
      name: files[0].name.split('/')[0],
      zip: await makeZip(files, new Date(d.now)),
      kind: 'auto',
      why: kind === 'daily' ? 'Once a day' : why,
      at: d.now,
    });
  } catch (e) {
    log('warn', 'the automatic export failed', e);
  } finally {
    busy = false;
  }
}
// (An alarm made again starts its wait again: only when there is none.)
if (api.alarms.get)
  Promise.resolve(api.alarms.get(ALARM))
    .then((a) => {
      if (!a) api.alarms.create(ALARM, { delayInMinutes: 60, periodInMinutes: DAY_MIN });
    })
    .catch(() => {});
api.alarms.onAlarm.addListener((a) => {
  if (a && a.name === ALARM) autoExport('daily', '');
});
let problemTimer = null;
/** Cancels the problem export waiting to be made. */
export function cancelAutoExport() {
  clearTimeout(problemTimer);
  problemTimer = null;
}
// A new alert makes a problem export, a little later: what follows the
// problem is part of it.
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.devAlerts) return;
  const before = changes.devAlerts.oldValue || {},
    fresh = Object.entries(changes.devAlerts.newValue || {}).filter(
      ([k, a]) => !before[k] && Date.now() - a.at < 5 * 6e4,
    );
  if (fresh.length) {
    clearTimeout(problemTimer);
    problemTimer = setTimeout(() => {
      problemTimer = null;
      autoExport('problem', fresh[fresh.length - 1][1].text);
    }, SETTLE_MS);
  }
});
