// Page only: how far the auto-save run of this tab is, for the menu. Added up
// from the events the work tab's page draws (WORK_EVENT: page-bridge.js,
// auto-save-runner.js).
import { WORK_EVENT } from '../../common/messages.js';

/** The VODs being saved: id -> { channel, title, saved, restorable }. */
const active = new Map();
/** VODs done and in all, of the current run; parts made smaller, once it is. */
let done = 0,
  total = 0,
  smaller = null;

/** Takes one event into account. A start after everything was done is a new run. */
export function noteWork(d) {
  const id = String(d.vodId);
  if (d.type === 'start') {
    if (!active.size && done >= total) done = 0;
    total = d.total || 1;
    smaller = null;
    active.set(id, { channel: d.channel || '', title: d.title || '', saved: 0, restorable: 0 });
  } else if (d.type === 'parts' && active.has(id)) {
    Object.assign(active.get(id), { saved: d.saved || 0, restorable: d.restorable || 0 });
  } else if (d.type === 'done' && active.delete(id)) done++;
  else if (d.type === 'compressing') smaller = { done: d.done || 0, total: d.total || 0 };
}
/** The answer to the menu: { active, done, total, smaller }. */
export const progressNow = () => ({ active: [...active.values()], done, total, smaller });

/** Starts listening (page-bridge.js). */
export const followProgress = () => window.addEventListener(WORK_EVENT, (ev) => noteWork(ev.detail || {}));
