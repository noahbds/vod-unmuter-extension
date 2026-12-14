// Dev page: the State tab. What the extension holds at this moment, which no
// log says: its alarms, its locks, the Twitch tabs and every copy of its code
// in them, and the background's own life.
import { card, badge, el, fill, muted, num, plural, size, span, table, when } from './dev-ui.js';
import { backgroundState, devAsk, session } from './dev-data.js';
import { lanes } from './dev-charts.js';
import { stepTable } from './dev-compress.js';
import { confirmBox } from './confirm.js';
import { api } from './shared.js';

const ALARMS = { 'vu-autosave': 'Auto-save run', 'vu-end-watch': 'Looks for streams that just ended', 'vu-own-tab-close': 'Closes the extension\'s own tab', 'vu-dev-faults': 'Ends the failure switches' };
const EVERY_MS = 2000;

export function stateTab(app) {
  const { d } = app;
  const now = el('div'), life = el('div');
  let b = null, p = null, problem = '', timer = null, box = null;
  const drawNow = () => {
    const t = Date.now(), h = b.held, until = (x) => (x > t ? `for ${span(x - t)} more at most` : '');
    const role = (id) => [id === h.ownTab && 'the extension\'s own', id === h.autoTab && h.autoBusyUntil > t && 'saving', id === h.compressTab && h.compressUntil > t && 'compressing'].filter(Boolean);
    const copies = (p && p.tabs) || [];
    fill(now,
      el('section', { class: 'cards' },
        card('Auto-save', h.autoBusyUntil > t ? 'Saving' : 'Idle', h.autoBusyUntil > t ? until(h.autoBusyUntil) : h.autoQueued ? 'another run is queued' : 'no run holds the lock'),
        card('Compressing', h.compressTab !== null && h.compressUntil > t ? `In tab ${h.compressTab}` : 'No', until(h.compressUntil)),
        card('Storage worker', p ? (p.workerAnswers ? 'Answers' : 'Doesn\'t answer') : 'Not known', p ? '' : problem, p && !p.workerAnswers ? 'bad' : ''),
        card('twitch.tv storage', p && p.usage ? size(p.usage.usage) : '–', p && p.usage ? `of ${size(p.usage.quota)}` : '')),
      el('div', { class: 'filters' },
        el('button', { type: 'button', disabled: h.ownTab === null ? '' : null, title: 'What it was doing is tried again in the next run', onclick: closeOwn }, 'Close the extension\'s own tab'),
        el('button', { type: 'button', disabled: h.autoBusyUntil > t || h.autoQueued ? null : '', title: 'When a run is gone but the next ones are still skipped', onclick: unlock }, 'Forget the run lock')),
      el('h2', null, 'Alarms'), b.alarms.length ? table([['Alarm', (a) => ALARMS[a.name] || a.name], ['Rings in', (a) => (a.scheduledTime > t ? span(a.scheduledTime - t) : `${span(t - a.scheduledTime)} late`), 'num'], ['Every', (a) => (a.periodInMinutes ? `${a.periodInMinutes} min` : 'once'), 'num'], ['Last rang', (a) => when((((d.life || {}).alarms || {})[a.name] || {}).at)], ['Latest ever', (a) => span((((d.life || {}).alarms || {})[a.name] || {}).maxLateMs), 'num']], b.alarms) : muted('None is set: auto-save is off.'),
      el('h2', null, 'Twitch tabs'), b.tabs.length ? table([['Tab', (x) => x.id], ['Page', (x) => x.path], ['Used for', (x) => role(x.id).join(', ')], ['State', (x) => (x.discarded ? 'put to sleep by the browser' : x.active ? 'in front' : 'in the background')]], b.tabs) : muted('None is open.'),
      p ? [p.steps && p.steps.length ? [el('h2', null, 'Compression, step by step'), stepTable(app, p.steps)] : '',
        el('h2', null, 'Copies of the extension\'s code in those tabs'), copies.length ? table([['Where', (x) => x.where], ['Page', (x) => x.path || ''], ['Checks', (x) => limiter(x.checks), 'num'], ['Downloads to save', (x) => limiter(x.saves), 'num'], ['Memory held', (x) => `${size(x.heldBytes)}${x.waitingForRoom ? `, ${num(x.waitingForRoom)} waiting` : ''}`, 'num'], ['VODs open', (x) => num(x.jobs.length), 'num'], ['Asked of storage', (x) => (x.storage ? `${num(x.storage.waiting)} waiting, ${num(x.storage.queued)} queued` : ''), 'num'], ['Slowest answer', (x) => (x.storage ? span(x.storage.slowestMs) : ''), 'num'], ['', (x) => (x.storage && x.storage.unavailable ? badge('No storage', 'bad') : '')]], copies) : muted('None answered.'),
        el('h2', null, 'Locks shared by the tabs'), p.locks && p.locks.held.length ? table([['Lock', (x) => x], ['Waiting for it', (x) => num(p.locks.pending.filter((y) => y === x).length), 'num']], [...new Set(p.locks.held)]) : muted('None is held.')] : muted(`The Twitch tabs' part can't be read: ${problem || 'asking…'}`),
      el('h2', null, 'What the background keeps'), table([['Name', (x) => x[0]], ['Size', (x) => size(x[1]), 'num']], b.bytes.slice().sort((x, y) => y[1] - x[1]).slice(0, 12)));
  };
  const closeOwn = async () => {
    if (!await confirmBox({ title: 'Close the extension\'s own tab?', text: 'A run or a compression going on in it stops. Saved sound stays, and the next run takes the rest.', button: 'Close the tab' })) return;
    await api.tabs.remove(b.held.ownTab).catch(() => {});
    read();
  };
  const unlock = async () => {
    if (!await confirmBox({ title: 'Forget the run lock?', text: 'The next run starts even if one is still going in a tab. Only do this when a run is stuck.', button: 'Forget it' })) return;
    await session.set({ autoBusyUntil: 0, autoQueued: false, autoTab: null });
    read();
  };
  const read = async () => {
    clearTimeout(timer);
    b = await backgroundState();
    try { p = await devAsk({ act: 'state' }, { open: false, quiet: true }); problem = ''; } catch (e) { p = null; problem = e.message; }
    drawNow();
    drawLife();
    if (box.isConnected) timer = setTimeout(again, EVERY_MS);
  };
  const again = () => { if (!box.isConnected) return; if (document.hidden) timer = setTimeout(again, EVERY_MS); else read(); };
  const drawLife = () => {
    const x = d.life || {}, starts = x.starts || [], to = d.live ? Date.now() : d.now, from = to - 24 * 36e5, recent = starts.filter((s) => s.at > from);
    const late = Object.entries(x.alarms || {}).flatMap(([name, a]) => (a.late || []).map((l) => Object.assign({ name }, l))).sort((a, c) => c.at - a.at);
    fill(life, el('h2', null, 'The background\'s life'), el('p', { class: 'muted' }, 'The browser stops the background when it has nothing to do, and starts it again for an alarm or a message. That is normal.'),
      recent.length ? [lanes([{ label: 'Started', bars: recent.map((s) => ({ cls: 'instant', from: s.at, to: s.at + 1, tip: `${when(s.at)}${s.browser ? ', with the browser or a reload' : ''}` })) }], { from, to, clock: true }), muted(`${plural(recent.length, 'start')} in 24 hours.`)] : muted('No start recorded yet.'),
      late.length ? [el('h2', null, 'Alarms that rang late'), table([['When', (l) => when(l.at)], ['Alarm', (l) => ALARMS[l.name] || l.name], ['Late by', (l) => span(l.ms), 'num']], late.slice(0, 50))] : '');
  };
  box = el('div', { id: 'state' }, d.live ? now : muted('An export doesn\'t hold what was running at that moment, only the background\'s history.'), life);
  drawLife();
  // (Once it's on the page: it reads again as long as it's shown.)
  if (d.live) { fill(now, muted('Reading…')); setTimeout(read, 0); }
  return { el: box, refresh: drawLife };
}
const limiter = (x) => (x ? `${num(x.running)} of ${num(x.limit)}${x.waiting ? `, ${num(x.waiting)} waiting` : ''}` : '');
