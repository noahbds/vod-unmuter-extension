// Background: a hidden twitch.tv page, for the work that needs one (saved
// audio lives in twitch.tv's storage; auto-save needs a www.twitch.tv page and
// the viewer's Twitch login). It replaces the visible twitch.tv/robots.txt
// tab of 1.x:
//  - Firefox: an iframe in the background page itself;
//  - Chrome: an iframe in an offscreen document (popup/host.html), since its
//    background is a service worker with no page.
// The frame is twitch.tv/robots.txt?vod-unmuter-host. Twitch forbids framing
// it (X-Frame-Options), so a session rule removes that header, for this one
// address, only for requests that don't come from a tab (tabId -1: the
// extension's own pages). Measured in both browsers: the extension's scripts
// run in the frame, and its storage is twitch.tv's own (not partitioned), so it
// sees the same saved audio as Twitch tabs.
//
// bridge.js, in the frame, connects a port ("vu-host"); requests go over it as
// { id, msg } and come back as { id, reply }. The frame is closed after a
// minute with nothing to do (not while an auto-save runs in it).
import { api, log } from './state.js';

export const HOST_URL = 'https://www.twitch.tv/robots.txt?vod-unmuter-host';
const RULE_ID = 1;
const CONNECT_MS = 20000;
const IDLE_MS = 60000;
const AUTO_MAX_MS = 45 * 60000; // safety: an auto-save that never reports back

let port = null;
let waiters = [];
const pending = new Map();
let seq = 0;
let idleTimer = null;
let autoUntil = 0;
let failedAt = 0;

api.runtime.onConnect.addListener((p) => {
  if (p.name !== 'vu-host' || p.sender && p.sender.tab) return;
  port = p;
  p.onMessage.addListener((m) => {
    const done = m && pending.get(m.id);
    if (done) { pending.delete(m.id); done(m.reply); }
  });
  p.onDisconnect.addListener(() => {
    if (port !== p) return;
    port = null;
    for (const done of pending.values()) done(null);
    pending.clear();
  });
  for (const w of waiters) w(true);
  waiters = [];
  scheduleClose();
});

async function allowFraming() {
  await api.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [{
      id: RULE_ID, priority: 1,
      action: { type: 'modifyHeaders', responseHeaders: [{ header: 'x-frame-options', operation: 'remove' }, { header: 'content-security-policy', operation: 'remove' }] },
      condition: { urlFilter: '|' + HOST_URL, resourceTypes: ['sub_frame'], tabIds: [-1] },
    }],
  });
}

async function openFrame() {
  await allowFraming();
  if (typeof document !== 'undefined' && document.body) {
    if (!document.getElementById('vu-host')) {
      const f = document.createElement('iframe');
      f.id = 'vu-host';
      f.src = HOST_URL;
      document.body.appendChild(f);
    }
    return;
  }
  if (!api.offscreen) throw new Error('no offscreen documents in this browser');
  const open = api.runtime.getContexts ? await api.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }) : [];
  if (open.length) return;
  await api.offscreen.createDocument({
    url: 'popup/host.html', reasons: ['IFRAME_SCRIPTING'],
    justification: 'Saved audio is stored in twitch.tv\'s browser storage: a hidden twitch.tv frame reads and saves it.',
  }).catch((e) => { if (!/single offscreen/i.test(String(e && e.message))) throw e; });
}

function closeFrame() {
  if (typeof document !== 'undefined' && document.body) {
    const f = document.getElementById('vu-host');
    if (f) f.remove();
  } else if (api.offscreen) api.offscreen.closeDocument().catch(() => {});
  port = null;
}

function scheduleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (pending.size || Date.now() < autoUntil) { scheduleClose(); return; }
    closeFrame();
  }, IDLE_MS);
}

// Opens the hidden page if needed. Resolves to true once it answers.
export async function hostReady() {
  if (port) return true;
  if (Date.now() - failedAt < 5 * 60000) return false; // it just failed: use a tab meanwhile
  try { await openFrame(); } catch (e) {
    log('warn', `hidden Twitch page: could not open it (${(e && e.message) || e}): a Twitch tab is used instead`);
    failedAt = Date.now();
    return false;
  }
  const ok = port ? true : await new Promise((resolve) => {
    waiters.push(resolve);
    setTimeout(() => resolve(false), CONNECT_MS);
  });
  if (!ok) {
    log('warn', 'hidden Twitch page: it did not answer: a Twitch tab is used instead');
    failedAt = Date.now();
    closeFrame();
  }
  return ok;
}

// Sends a bridge.js message ({ vu: 'storage' | 'autosave' | 'autoPing', … })
// to the hidden page. Resolves to its reply, or null.
export async function askHost(msg, timeoutMs = 10 * 60000) {
  if (!(await hostReady())) return null;
  const id = ++seq;
  const reply = await new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(id); resolve(null); }, timeoutMs);
    pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
    try { port.postMessage({ id, msg }); } catch (e) { pending.delete(id); clearTimeout(timer); resolve(null); }
  });
  if (msg.vu === 'autosave' && reply && reply.accepted) autoUntil = Date.now() + AUTO_MAX_MS;
  scheduleClose();
  return reply;
}

// The auto-save run in the hidden page is over: it may close once idle.
export function hostAutoFinished() {
  autoUntil = 0;
  scheduleClose();
}

export const hostConnected = () => !!port;
