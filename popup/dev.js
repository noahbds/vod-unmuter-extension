// The dev version's Dev page (dev.html), opened from the menu's Help tab
// (only in a temporary or unpacked install). Everything the extension
// records for debugging, live or from an export:
//   dev-data.js    where it comes from (a Twitch tab's dev log, storage.local,
//                  or an opened export)
//   dev-runs.js / dev-run.js   Auto-save runs, and one run
//   dev-race.js / dev-speed.js / dev-compress.js / dev-state.js   those tabs
//   dev-charts.js  the charts they share
//   dev-tabs.js    Overview, Channels, Storage, Tools, Compare
//   dev-vods.js    the VODs, and one VOD's whole story
//   dev-lines.js   Log and Trace
//   dev-graphs.js  lines, dots, grids, stacked columns
//   dev-story.js, dev-timeline.js, dev-coverage.js, dev-requests.js, dev-sound.js, dev-rules.js   those tabs
//   dev-channel.js / dev-rundiff.js / dev-vod-more.js / dev-space.js   one channel, two runs, the rest of a VOD's page and of Storage
//   dev-export.js / dev-import.js   everything as a ZIP, and back
// What counts as a problem: src/dev/findings.js, the same on both.
import { $, api, ask } from './shared.js';
import { backgroundState, devAsk, fromParts, loadLive, setStats } from './dev-data.js';
import { exportFiles } from './dev-export.js';
import { filesOf, readExport } from './dev-import.js';
import { makeZip } from './zip.js';
import { confirmBox } from './confirm.js';
import { download, el, link, num, size, when } from './dev-ui.js';
import { channelsTab, compareTab, FAULTS, overviewTab, storageTab, toolsTab } from './dev-tabs.js';
import { runsTab, squeezed } from './dev-runs.js';
import { runPage } from './dev-run.js';
import { raceTab } from './dev-race.js';
import { speedTab } from './dev-speed.js';
import { compressTab } from './dev-compress.js';
import { stateTab } from './dev-state.js';
import { logTab, traceTab } from './dev-lines.js';
import { channelPage } from './dev-channel.js';
import { coverageTab } from './dev-coverage.js';
import { requestsTab } from './dev-requests.js';
import { storyTab } from './dev-story.js';
import { timelineTab } from './dev-timeline.js';
import { soundTab } from './dev-sound.js';
import { rulesTab } from './dev-rules.js';
import { runDiffPage } from './dev-rundiff.js';
import { archiveOf } from '../src/dev/archive.js';
import { marksOf } from '../src/dev/compare.js';
import { vodPage, vodsTab } from './dev-vods.js';
import { markSleep } from '../src/dev/awake.js';
import { findings, sleepsOf, vodList } from '../src/dev/findings.js';
import { matcher } from '../src/dev/signals.js';
import { ACTION_DEVLOG_CLEAR, ACTION_DEVTRACE } from '../src/common/protocol.js';

const TABS = {
  overview: ['Overview', overviewTab], story: ['Story', storyTab], vods: ['VODs', vodsTab], runs: ['Auto-save runs', runsTab], race: ['Race', raceTab], coverage: ['Coverage', coverageTab], requests: ['Requests', requestsTab], compression: ['Compression', compressTab], speed: ['Speed', speedTab], channels: ['Channels', channelsTab],
  log: ['Log', logTab], trace: ['Trace', traceTab], timeline: ['Timeline', timelineTab], storage: ['Storage', storageTab], sound: ['Sound', soundTab], state: ['State', stateTab], rules: ['Rules', rulesTab], tools: ['Tools', toolsTab], compare: ['Compare', compareTab],
};
const sources = []; // [0]: this browser; then the opened exports
let shown = { tab: 'overview', view: null };

const app = {
  d: null, vods: [], vodByKey: new Map(), archive: [],
  sources: () => sources.filter(Boolean),
  go(tab, filter, words) {
    // (findings' filters name the VOD's folder `vod`, like the Trace tab does.)
    show(tab, filter === undefined ? null : filter, words);
    scrollTo(0, 0);
  },
  openVod(key, say) { show('vod', key); scrollTo(0, 0); if (say && shown.view.say) shown.view.say(say); },
  openRun(key) { show('run', key); scrollTo(0, 0); },
  show: (tab) => show(tab, null),
  compared: () => { const at = sources.indexOf(app.d); return at > 0 ? [sources[0], app.d] : [sources[1], sources[0]]; },
  async reload(then) { await load(false); if (then) then(); },
  banner: faultBanner,
};

function use(d) {
  app.d = d;
  d.vodByKey = app.vodByKey = new Map();
  app.vods = vodList(d);
  for (const v of app.vods) if (v.key) app.vodByKey.set(v.key, v);
  app.archive = archiveOf(d, app.vods);
}

// ---- tabs. The address keeps the one shown (and the VOD or run), for a reload.
const PAGES = { vod: ['vods', vodPage], run: ['runs', runPage], rundiff: ['runs', runDiffPage], channel: ['channels', channelPage] }; // pages of one thing: the tab they belong to
function show(tab, arg = null, extra) {
  if (!PAGES[tab] && !TABS[tab]) tab = 'overview';
  if (tab === 'compare' && sources.length < 2) tab = 'overview';
  const view = PAGES[tab] ? PAGES[tab][1](app, arg) : TABS[tab][1](app, arg, extra);
  shown = { tab, arg, view };
  $('main').replaceChildren(view.el);
  if (view.refresh && (tab === 'log' || tab === 'trace')) requestAnimationFrame(() => dispatchEvent(new Event('resize')));
  const hash = PAGES[tab] ? `#${tab}=${encodeURIComponent(arg)}` : `#${tab}`;
  if (location.hash !== hash) history.pushState(null, '', hash);
  tabs();
}
function tabs() {
  const on = PAGES[shown.tab] ? PAGES[shown.tab][0] : shown.tab;
  $('tabs').replaceChildren(...Object.entries(TABS).filter(([k]) => k !== 'compare' || sources.length > 1).map(([k, [title]]) => el('button', { type: 'button', 'data-tab': k, class: k === on ? 'on' : '', 'aria-current': k === on ? 'page' : null, onclick: () => app.go(k) }, title)));
}
function fromHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  const [page, ...rest] = h.split('='), arg = rest.join('=');
  if (!PAGES[page]) show(h || 'overview'); else if (page === 'vod' && !app.vodByKey.has(arg)) show('vods'); else show(page, arg);
}
addEventListener('popstate', () => { if (app.d) fromHash(); });

// ---- header
function header() {
  const { d } = app;
  $('notDev').hidden = d.dev;
  $('pageError').hidden = !d.error;
  $('pageError').textContent = d.error;
  $('meta').textContent = `${d.version || ''} · ${d.live ? `loaded ${when(d.now)}` : `exported ${new Date(d.now).toLocaleString()}`}`;
  $('source').hidden = sources.length < 2;
  $('source').replaceChildren(...sources.map((s, i) => el('option', { value: String(i) }, s.name)));
  $('source').value = String(sources.indexOf(d));
  $('notLive').hidden = d.live;
  if (!d.live) $('notLive').replaceChildren(`You are looking at an export (${d.name}), not at this browser. `, link('Close it', closeExport), ' · ', link('Compare it', () => app.go('compare')));
  for (const id of ['refresh', 'export', 'clear']) $(id).hidden = !d.live;
  $('liveLabel').hidden = !d.live;
  if (!d.live) $('livebar').hidden = true;
  faultBanner();
}
let faultTimer = null;
function faultBanner() {
  const f = sources[0] && sources[0].faults;
  const on = f && f.until > Date.now() ? Object.keys(FAULTS).filter((k) => f[k]) : [];
  clearTimeout(faultTimer);
  $('faultsOn').hidden = !on.length;
  if (!on.length) return;
  $('faultsOn').replaceChildren(`Failures are being made up: ${on.map((k) => FAULTS[k][0].toLowerCase()).join(', ')}. Off by themselves at ${when(f.until)}. `, link('Turn off now', async () => { sources[0].faults = null; await api.storage.local.set({ devFaults: null }); faultBanner(); if (shown.tab === 'tools') show('tools'); }));
  faultTimer = setTimeout(() => { faultBanner(); if (shown.tab === 'tools') show('tools'); }, f.until - Date.now() + 500);
}

async function load(redraw = true) {
  $('refresh').disabled = true;
  $('refresh').textContent = 'Loading…';
  const d = await loadLive();
  const was = sources[0];
  sources[0] = d;
  if (!app.d || app.d === was) { use(d); header(); if (redraw) { if (shown.view) show(shown.tab, shown.arg); else fromHash(); } }
  $('refresh').disabled = false;
  $('refresh').textContent = 'Refresh';
  api.storage.local.set({ devAlertsSeen: Date.now() }); // (clears the toolbar icon's mark)
}

// ---- exports
async function openExports(items) {
  for (const item of items) {
    const name = (item.name || 'export').replace(/\.zip$/, '');
    $('open').disabled = true;
    $('open').textContent = 'Opening…';
    try {
      const d = fromParts(readExport(await filesOf(item), name));
      sources.push(d);
      use(d);
      shown.view = null;
      header();
      show('overview');
    } catch (e) {
      $('pageError').hidden = false;
      $('pageError').textContent = `${name} can't be opened: ${e.message}`;
    }
    $('open').disabled = false;
    $('open').textContent = 'Open an export…';
  }
}
function closeExport() {
  sources.splice(sources.indexOf(app.d), 1);
  use(sources[0]);
  header();
  show('overview');
}
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => { const files = [...$('file').files]; await openExports(files); $('file').value = ''; });
addEventListener('dragover', (e) => { e.preventDefault(); });
addEventListener('drop', (e) => {
  e.preventDefault();
  const list = [...((e.dataTransfer && e.dataTransfer.items) || [])].filter((x) => x.kind === 'file');
  openExports(list.map((x) => (x.webkitGetAsEntry && x.webkitGetAsEntry()) || x.getAsFile()));
});
$('source').addEventListener('change', () => { use(sources[Number($('source').value)]); header(); show('overview'); });

// Every trace, a page at a time (newest first), so no single message carries
// all of them; then how every saved part is stored.
const EXPORT_PAGE = 10000;
const EXPORT_MAX = 200000; // as many as the persistent log keeps (store/dev-db.js)
async function allTraces(progress) {
  const pages = [];
  for (let beforeId = 0, n = 0; n < EXPORT_MAX;) {
    const reply = await ask(ACTION_DEVTRACE, { filter: { limit: EXPORT_PAGE, beforeId } }, true);
    if (!reply || !Array.isArray(reply.lines)) throw new Error('the Twitch tab didn\'t answer');
    pages.unshift(reply.lines);
    n += reply.lines.length;
    progress(n);
    if (reply.lines.length < EXPORT_PAGE || !reply.lines[0].id) break;
    beforeId = reply.lines[0].id; // oldest of this page
  }
  return pages.flat();
}
$('export').addEventListener('click', async () => {
  const b = $('export');
  b.disabled = true;
  try {
    await load(false); // the newest log, runs and saved VODs
    const d = sources[0];
    const traces = d.page ? await allTraces((n) => { b.textContent = `Reading… ${num(n)}`; }) : [];
    b.textContent = 'Twitch\'s answers…';
    const answers = d.page ? await d.answerTexts([...new Set(traces.filter((l) => l.stage === 'answer' && l.data && l.data.answer).map((l) => l.data.answer))]) : {};
    const parts = {};
    const saved = d.page ? d.vods.filter((v) => v.segments > 0) : [];
    for (const [i, v] of saved.entries()) { b.textContent = `Saved parts… ${i + 1}/${saved.length}`; try { parts[v.vod] = (await devAsk({ act: 'parts', vod: v.vod })).parts; } catch (e) { /* that VOD goes without */ } }
    b.textContent = 'What runs now…';
    const liveState = { at: Date.now(), background: await backgroundState(), page: d.page ? await devAsk({ act: 'state' }, { open: false, quiet: true }).catch(() => null) : null };
    b.textContent = 'Zipping…';
    await new Promise((r) => setTimeout(r, 30));
    const files = exportFiles({ now: d.now, version: d.version, userAgent: d.userAgent, bg: d.bg.concat(d.answers).sort((a, b) => a.t - b.t), answers, runs: d.runs, muteWatch: d.muteWatch, selections: d.selections, autoState: d.autoState, settings: d.settings, tools: d.tools, life: d.life, history: d.history, watched: d.watched, archive: d.archive, space: d.space, awake: d.awake, snapshots: d.snapshots, lastExport: d.lastExport, liveState, parts, page: d.page ? { lines: d.lines, vods: d.vods, requests: d.requests } : null, pageError: d.error, traces });
    download(files[0].name.split('/')[0] + '.zip', await makeZip(files, new Date(d.now)), 'application/zip');
    d.lastExport = { at: d.now, version: d.version, problems: marksOf(findings(d)) };
    await api.storage.local.set({ devLastExport: d.lastExport });
    show(shown.tab, shown.arg);
  } catch (e) {
    $('pageError').hidden = false;
    $('pageError').textContent = `The export failed: ${e.message}`;
  } finally {
    b.disabled = false;
    b.textContent = 'Export…';
  }
});

$('refresh').addEventListener('click', () => load());
$('clear').addEventListener('click', async () => {
  if (!await confirmBox({ title: 'Clear the logs?', text: 'This empties the log, the traces, Twitch\'s answers, the auto-save run history, the mute watch\'s timelines and what the tools found. Saved audio, the VODs\' check history, and what the graphs over weeks are made of stay.', button: 'Clear logs' })) return;
  await api.storage.local.set({ devBgLog: [], devAnswers: [], devRuns: [], devMuteWatch: {}, devSelections: [], devAlerts: {}, devLife: null, devSnapshots: [], devLastExport: null });
  const r = await ask(ACTION_DEVLOG_CLEAR, null, true);
  await load();
  if (!r || r.error) { $('pageError').hidden = false; $('pageError').textContent = 'Only the background\'s part was emptied: the Twitch tab didn\'t answer.'; }
});

// ---- live view: new lines every 2 s, only while this page is in front. It
// never opens a Twitch tab, and doesn't keep the extension's own one open.
let lastId = 0, liveTimer = null, polling = false;
const LIVE_MS = 2000, LIVE_RETRY_MS = 15000; // (after a failure: less often)
const liveOn = () => $('live').checked && !document.hidden && app.d && app.d.live;
function liveBar(tabsNow, problem) {
  const jobs = new Map();
  let checks = 0, saves = 0, held = 0;
  for (const t of tabsNow) {
    checks += t.checks.running; saves += t.saves.running; held += t.heldBytes;
    for (const j of t.jobs) if (j.auto || j.current) { const k = `${j.vod} ${j.q} ${t.instance}`; jobs.set(k, Object.assign({ where: t.where }, j)); }
  }
  const doing = (j) => (j.room ? 'waiting for room' : j.compressing ? `compressing ${j.compressDone || 0}/${j.compressTotal || '?'}` : j.checked < j.muted && !j.finished ? `checking ${j.checked}/${j.muted}` : j.saving ? `saving ${j.saved}/${j.restorable}` : `${j.restorable}/${j.muted} restorable, ${j.saved} saved`);
  const active = [...jobs.values()].filter((j) => j.auto || j.saving || j.compressing || j.checked < j.muted).concat([...jobs.values()].filter((j) => !(j.auto || j.saving || j.compressing || j.checked < j.muted))).slice(0, 6);
  $('livebar').hidden = false;
  $('livebar').replaceChildren(el('b', null, 'Now'), problem ? el('span', null, problem) : el('span', null, `${checks} check(s) and ${saves} download(s) running, ${size(held)} of 45 MB held`),
    ...tabsNow.filter((t) => t.compress).slice(0, 1).map(({ compress: c }) => el('span', { class: 'job' }, link(`${(app.vodByKey.get(c.vod) || {}).channel || 'VOD'} (auto-save)`, () => app.openVod(c.vod)), ` ${squeezed(c)}`)),
    ...active.map((j) => el('span', { class: 'job' }, link(`${j.channel || (app.vodByKey.get(j.vod) || {}).channel || 'VOD'}${j.auto ? ' (auto-save)' : ''}`, () => app.openVod(j.vod)), ` ${doing(j)}`)));
}
async function poll() {
  clearTimeout(liveTimer);
  if (!liveOn() || polling) return;
  polling = true;
  let wait = LIVE_MS;
  try {
    const r = await devAsk({ act: 'live', afterId: lastId }, { open: false, quiet: true });
    const first = !lastId;
    if (r.lines.length) lastId = r.lines[r.lines.length - 1].id;
    liveBar(r.tabs);
    // (The runs' progress isn't in any line: drawn again while one goes on, and once after.)
    const busy = r.tabs.some((t) => t.compress || t.jobs.some((j) => j.auto && !j.finished || j.saving));
    const moving = busy || (app.live && app.live.busy);
    app.live = { at: Date.now(), tabs: r.tabs, steps: r.steps, busy };
    if (!first && r.lines.length) addLines(r.lines, r.stats || []);
    if (app.d === sources[0]) { if (moving && PAGES.run[0] === (PAGES[shown.tab] || [shown.tab])[0]) shown.view.refresh(); else if (shown.view.tick) shown.view.tick(); }
  } catch (e) { wait = LIVE_RETRY_MS; liveBar([], /no Twitch tab/.test(e.message) ? 'No Twitch tab is open: nothing can run in one.' : `Nothing to show: ${e.message}.`); }
  polling = false;
  if (liveOn()) liveTimer = setTimeout(poll, wait);
}
function addLines(lines, stats) {
  const d = sources[0];
  d.now = Date.now();
  d.lines = d.lines.concat(lines.filter((l) => l.level !== 'trace'));
  setStats(d, stats);
  use(d);
  if (shown.view.add) shown.view.add(markSleep(lines, sleepsOf(d)), matcher); else if (shown.view.live) shown.view.refresh();
}
$('live').addEventListener('change', () => { lastId = 0; $('livebar').hidden = !$('live').checked; if ($('live').checked) load().then(poll); else clearTimeout(liveTimer); });
document.addEventListener('visibilitychange', poll);

// The background's lines and runs show as they come.
const FIELDS = { devBgLog: ['bg', []], devAnswers: ['answers', []], devRuns: ['runs', []], devMuteWatch: ['muteWatch', {}], devSelections: ['selections', []], autoState: ['autoState', {}], devFaults: ['faults', null], devLife: ['life', {}], watchedVods: ['watched', {}], devArchive: ['archive', {}], devSpace: ['space', []], devAwake: ['awake', []], devSnapshots: ['snapshots', []] };
let drawTimer = null;
api.storage.onChanged.addListener((changes, area) => {
  const d = sources[0];
  if (area !== 'local' || !d) return;
  const old = d.bg;
  const names = Object.keys(changes).filter((k) => FIELDS[k]);
  if (changes.devAlerts && changes.devAlerts.newValue && !document.hidden) api.storage.local.set({ devAlertsSeen: Date.now() });
  if (!names.length) return;
  for (const k of names) d[FIELDS[k][0]] = changes[k].newValue ?? FIELDS[k][1];
  if (changes.devFaults) faultBanner();
  if (app.d !== d) return;
  if (changes.autoState || changes.devMuteWatch) use(d); // (the VOD list has them)
  if (changes.devBgLog && shown.view && shown.view.add) { const from = old.length ? old[old.length - 1].t : 0; shown.view.add(d.bg.filter((l) => l.t > from), matcher); } else if (shown.view && shown.view.live && (changes.devRuns || changes.devBgLog)) { clearTimeout(drawTimer); drawTimer = setTimeout(() => { if (shown.view.live) shown.view.refresh(); }, 400); }
});

load();
