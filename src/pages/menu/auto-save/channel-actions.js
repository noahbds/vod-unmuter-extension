// Menu, Auto-save tab: what a channel's or a VOD's buttons do.
import { api } from '../../page-parts/background-request.js';
import { confirmBox } from '../../page-parts/confirm-box.js';
import { VU_AUTO_CHECK_NOW, VU_SAVE_VODS } from '../../../common/messages.js';
import { cleanRules } from '../../../common/settings-defaults.js';
import { amount } from '../saved/saved-model.js';

/** Changes one of the synced lists of channels. */
async function changeList(key, change) {
  const { [key]: list } = await api.storage.sync.get({ [key]: [] });
  await api.storage.sync.set({ [key]: [...new Set(change(list))] });
}

/** Changes a channel's rule ({ paused, keepDays }; undefined: no rule). */
async function setRule(login, change) {
  const { channelRules } = await api.storage.sync.get({ channelRules: {} });
  const rule = Object.assign({}, channelRules[login], change);
  await api.storage.sync.set({ channelRules: cleanRules(Object.assign({}, channelRules, { [login]: rule })) });
}

/** Adds a channel to auto-save, and looks at it now. */
export async function addChannel(login) {
  await changeList('autoChannels', (list) => list.concat(login));
  api.runtime.sendMessage({ vu: VU_AUTO_CHECK_NOW }).catch(() => {});
}
/** Stops auto-saving a channel added by hand (what is saved stays). */
export async function removeChannel(login) {
  await setRule(login, { paused: undefined });
  await changeList('autoChannels', (list) => list.filter((c) => c !== login));
}
/** Leaves a followed channel out of auto-save, or takes it again. */
export const leaveOut = (login, out) =>
  changeList('leftOut', (list) => (out ? list.concat(login).sort() : list.filter((c) => c !== login)));
/** Pauses a channel, or resumes it (the background then looks at it now). */
export const pause = (login, paused) => setRule(login, { paused: paused || undefined });

/**
 * Keeps a channel's saved audio `days` (0: always; undefined: as in
 * Settings; `usual`: that setting). Asks first when that deletes something
 * now. Gives whether it was changed.
 */
export async function keepFor(login, days, usual) {
  const { savedCache } = await api.storage.local.get({ savedCache: null });
  const kept = days === undefined ? usual : days;
  const old = ((savedCache && savedCache.vods) || []).filter(
    (v) => kept && String(v.channel).toLowerCase() === login && !v.pinned && v.savedAt < Date.now() - kept * 864e5,
  );
  if (
    old.length &&
    !(await confirmBox({
      title: `Keep ${login}'s audio for ${kept} days?`,
      text: `${amount(old)}, saved longer ago than that: deleted for good. Pinned VODs are kept.`,
      button: 'Delete older ones',
    }))
  )
    return false;
  await setRule(login, { keepDays: days });
  return true;
}

/** Asks to save these VODs now. Gives { text, bad }: what came of it. */
export async function saveNow(vodIds) {
  const r = await api.runtime.sendMessage({ vu: VU_SAVE_VODS, vodIds }).catch(() => null);
  if (!r || r.error) return { text: (r && r.error) || 'The extension did not answer. Try again.', bad: true };
  const [first] = r.vods;
  const what = r.vods.length > 1 ? `${r.vods.length} VODs` : `“${first.title || first.channel || 'the VOD'}”`;
  const run = r.run || {};
  if (run.busy) return { text: `${what}: saved next, after the current run.` };
  if (run.noAccess) return { text: "The extension isn't allowed on twitch.tv: click Allow at the top.", bad: true };
  if (run.noTab) return { text: `${what}: saved at the next check that finds an open Twitch tab.` };
  if (!run.work) return { text: `${what}: the Twitch tab didn't answer. Tried again at the next check.`, bad: true };
  return { text: `Saving ${what}. You can close this menu.` };
}
