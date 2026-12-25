// Menu, Auto-save tab: the card at the top. What auto-save is doing, how far
// it is, and when it looks again.
import { $, api } from '../../page-parts/background-request.js';
import { VU_AUTO_CHECK_NOW, VU_AUTO_PROGRESS } from '../../../common/messages.js';
import { timeAgo } from '../../../common/format.js';
import { progressText } from './channel-model.js';

/** The auto-save alarm (background/auto-save-schedule.js). */
const ALARM = 'vu-autosave';
/** How often a run's progress is asked for, while the card is on screen. */
const ASK_EVERY_MS = 1000;
/** And whether one started, when none is going. */
const LOOK_EVERY_MS = 5000;

/** Shows a title, a line under it, and a bar when `percent` is a number. */
function show({ title, detail, percent = null }) {
  if ($('runTitle').textContent !== title) $('runTitle').textContent = title;
  $('runDetail').textContent = detail || '';
  $('runBar').hidden = percent === null;
  if (percent === null) return;
  $('runFill').style.width = `${percent}%`;
  $('runBar').setAttribute('aria-valuenow', String(percent));
}

/** "next check in 12 min", or '' when it isn't known. */
async function nextCheck() {
  const alarm = await api.alarms.get(ALARM).catch(() => null);
  if (!alarm) return '';
  const min = Math.round((alarm.scheduledTime - Date.now()) / 6e4);
  return min < 1 ? 'next check in a moment' : `next check in ${min} min`;
}

/**
 * Draws the card: the run going on, else what auto-save waits for, else when
 * it looks again. `count`: how many channels are looked at. Their
 * problems are said under it, not here. True while a run is going.
 */
async function draw({ state, count }) {
  const p = progressText(await api.runtime.sendMessage({ vu: VU_AUTO_PROGRESS }).catch(() => null));
  if (p) {
    show(p);
    return true;
  }
  if (Object.values(state.vods || {}).some((v) => v.running)) {
    show({ title: 'Saving…', detail: '' });
    return true;
  }
  if (!count) show({ title: 'Auto-save is off', detail: 'Add a channel, or turn on "Channels I follow" in Options.' });
  else {
    const channels = `${count} channel${count === 1 ? '' : 's'}`;
    const detail = [channels, await nextCheck()].filter(Boolean).join(' · ');
    if (/^Waiting /.test(state.note)) show({ title: state.note, detail });
    else if (state.note) show({ title: 'Waiting', detail: state.note });
    else show({ title: state.lastRun ? `Checked ${timeAgo(state.lastRun)}` : 'Not checked yet', detail });
  }
  return false;
}

/**
 * Keeps the card up to date while the tab is on screen. `now()` gives {
 * state, count }. Returns the function that draws it at once.
 */
export function startStatusCard(now) {
  let timer = null,
    turn = 0;
  const tick = async () => {
    clearTimeout(timer);
    if (document.hidden || $('panel-auto').hidden) return;
    const mine = ++turn;
    const busy = await draw(now());
    if (mine === turn) timer = setTimeout(tick, busy ? ASK_EVERY_MS : LOOK_EVERY_MS);
  };
  document.addEventListener('visibilitychange', tick);
  $('checkNow').addEventListener('click', async () => {
    const b = $('checkNow');
    b.disabled = true;
    b.textContent = 'Checking…';
    await api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW, all: true }).catch(() => {});
    b.disabled = false;
    b.textContent = 'Check now';
    tick();
  });
  return tick;
}
