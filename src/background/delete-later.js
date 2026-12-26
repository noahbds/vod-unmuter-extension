// Background: deleting saved audio from the menu, with 30 seconds to undo it.
// What waits is in storage.local ("pendingDelete": [{ id, vodKeys, at (when
// it is deleted), tries }]), so closing the menu or the browser doesn't lose it.
import { api, log } from './background-state.js';
import { askTwitchTab } from './menu-requests.js';
import { ACTION_DELETE } from '../common/messages.js';

/** The alarm that deletes what has waited long enough. */
export const DELETE_ALARM = 'vu-delete';
/** The time to undo, in minutes: the shortest alarm browsers allow. */
const WAIT_MINUTES = 0.5;
/** An alarm can ring a little early. */
const EARLY_MS = 2000;
/** Twitch can't be reached: tried again this often, this many times. */
const RETRY_MINUTES = 1;
const TRIES = 10;

/** The last change of the list: the next one waits for it. */
let turn = Promise.resolve();
/** Applies `change(list)`, which returns the new list, one at a time. */
function updatePending(change) {
  const run = turn.then(async () => {
    const { pendingDelete } = await api.storage.local.get({ pendingDelete: [] });
    await api.storage.local.set({ pendingDelete: change(pendingDelete) });
  });
  turn = run.catch(() => {});
  return run;
}

/** Deletes these saved VODs in 30 seconds. Gives the id that undoes it. */
export async function deleteLater(vodKeys) {
  const keys = (Array.isArray(vodKeys) ? vodKeys : []).filter((k) => typeof k === 'string');
  if (!keys.length) return { error: 'nothing to delete' };
  const id = Math.random().toString(36).slice(2);
  await updatePending((list) => list.concat({ id, vodKeys: keys, at: Date.now() + WAIT_MINUTES * 6e4, tries: 0 }));
  api.alarms.create(DELETE_ALARM, { delayInMinutes: WAIT_MINUTES });
  return { id };
}

/** Keeps what was about to be deleted. `undone` is false when it was too late. */
export async function undoDelete(id) {
  let undone = false;
  await updatePending((list) => {
    undone = list.some((x) => x.id === id && !x.going);
    return undone ? list.filter((x) => x.id !== id) : list;
  });
  return { undone };
}

/** The deletion going on, if any. */
let deleting = null;
/** Deletes what has waited long enough (the alarm, or the browser starting). */
export function deleteDue() {
  if (!deleting)
    deleting = runDue()
      .catch((e) => log('warn', `deleting saved audio failed: ${(e && e.message) || e}`))
      .finally(() => {
        deleting = null;
      });
  return deleting;
}

/**
 * One pass over the list.
 * - What is being deleted is marked first (`going`), so an undo that comes too
 *   late says so. The alarm is set again before deleting, in case the browser
 *   stops the background meanwhile: deleting twice does nothing.
 * - Without an answer it waits and is tried again; after TRIES times it is
 *   given up, and the VODs show in the menu again.
 */
async function runDue() {
  let due = [];
  await updatePending((list) => {
    due = list.filter((x) => x.at <= Date.now() + EARLY_MS);
    return list.map((x) => (due.includes(x) ? Object.assign({}, x, { going: true }) : x));
  });
  if (due.length) {
    api.alarms.create(DELETE_ALARM, { delayInMinutes: RETRY_MINUTES });
    const ids = due.map((x) => x.id);
    const reply = await askTwitchTab({ action: ACTION_DELETE, vodKeys: due.flatMap((x) => x.vodKeys) }, true);
    const failed = !reply || !!reply.error;
    if (failed)
      log('warn', `saved audio not deleted yet: ${(reply && reply.error) || 'no answer'} (tried again in a minute)`);
    await updatePending((list) =>
      list
        .filter((x) => !ids.includes(x.id) || (failed && x.tries + 1 < TRIES))
        .map((x) =>
          ids.includes(x.id)
            ? { id: x.id, vodKeys: x.vodKeys, tries: x.tries + 1, at: Date.now() + RETRY_MINUTES * 6e4 }
            : x,
        ),
    );
  }
  const { pendingDelete } = await api.storage.local.get({ pendingDelete: [] });
  if (!pendingDelete.length) {
    await api.alarms.clear(DELETE_ALARM);
    return;
  }
  const next = Math.min(...pendingDelete.map((x) => x.at));
  api.alarms.create(DELETE_ALARM, { delayInMinutes: Math.max(WAIT_MINUTES, (next - Date.now()) / 6e4) });
}
