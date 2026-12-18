// The dev version's Dev page (dev.html), opened from the menu's Help tab
// (only in a temporary or unpacked install). Everything the extension
// records for debugging, live or from an export:
import { $, api, askBackground as askMenu } from '../page-parts/background-request.js';
import { askBackground, devAsk, fromParts, loadLive, readPage, setStats } from './data/data.js';
import { allTraces } from './data/gather.js';
import { exportBox, exportFacts, timeInput, timeOf } from './data/exportbox.js';
import { exportsTab } from './data/exports.js';
import { clearKept, keep, listKept, setOpen, zipOf } from './data/library.js';
import { notesTab } from './data/notes.js';
import { palette, paletteItems } from './kit/palette.js';
import { dragToZoom, pictureButton } from './kit/chart-tools.js';
import { failuresTab } from './tabs/failures-tab.js';
import { momentPage } from './tabs/moment-tab.js';
import { filesOf, readExport } from './data/import.js';
import { makeZip, readZip } from './kit/zip.js';
import { confirmBox } from '../page-parts/confirm-box.js';
import { el, fill, link, num, plural, size, span, when } from './kit/dev-ui.js';
import { channelsTab, compareTab, FAULTS, overviewTab, storageTab, toolsTab } from './tabs/overview-tab.js';
import { runsTab, squeezed } from './tabs/runs-tab.js';
import { runPage } from './tabs/run-tab.js';
import { raceTab } from './tabs/race-tab.js';
import { speedTab } from './tabs/speed-tab.js';
import { ssaiTab } from './tabs/ssai-tab.js';
import { compressTab } from './tabs/compress-tab.js';
import { stateTab } from './tabs/state-tab.js';
import { logTab, traceTab } from './tabs/log-and-trace-tab.js';
import { channelPage } from './tabs/channel-tab.js';
import { coverageTab } from './tabs/coverage-tab.js';
import { requestsTab } from './tabs/requests-tab.js';
import { storyTab } from './tabs/story-tab.js';
import { timelineTab } from './tabs/timeline-tab.js';
import { soundTab } from './tabs/sound-tab.js';
import { rulesTab } from './tabs/rules-tab.js';
import { runDiffPage } from './tabs/run-diff-tab.js';
import { archiveOf } from '../../dev/analysis/archive.js';
import { marksOf } from '../../dev/analysis/compare.js';
import { vodPage, vodsTab } from './tabs/vods-tab.js';
import { markSleep } from '../../dev/analysis/awake.js';
import { findings } from '../../dev/analysis/findings/rules.js';
import { runsOf, sleepsOf } from '../../dev/analysis/findings/runs.js';
import { vodList } from '../../dev/analysis/findings/vods.js';
import { sliceOf } from '../../dev/analysis/slice.js';
import { matcher } from '../../dev/analysis/signals.js';
import { ACTION_DEVLOG_CLEAR } from '../../common/messages.js';

//   data/          where it comes from (data.js: a Twitch tab's dev log,
//                  storage.local, or an opened export), exports (export.js,
//                  import.js, exportbox.js), notes, the static report
//   tabs/          one file per tab (overview-tab.js, runs-tab.js / run-tab.js,
//                  vods-tab.js / vod-more-tab.js, log-and-trace-tab.js, …)
//   kit/           what the tabs share: dev-ui.js (tables, bars, numbers),
//                  charts.js, graphs.js, chart-tools.js, palette.js, zip.js
// This file is the page's frame: the header, tab routing (the address keeps
// the tab shown), exports opened, the period shown, and the live view.
// What counts as a problem: src/dev/analysis/findings/rules.js, the same on both.

const TABS = {
  overview: ['Overview', overviewTab],
  failures: ['Failures', failuresTab],
  story: ['Story', storyTab],
  vods: ['VODs', vodsTab],
  runs: ['Auto-save runs', runsTab],
  ssai: ['SSAI', ssaiTab],
  race: ['Race', raceTab],
  coverage: ['Coverage', coverageTab],
  requests: ['Requests', requestsTab],
  compression: ['Compression', compressTab],
  speed: ['Speed', speedTab],
  channels: ['Channels', channelsTab],
  log: ['Log', logTab],
  trace: ['Trace', traceTab],
  timeline: ['Timeline', timelineTab],
  storage: ['Storage', storageTab],
  sound: ['Sound', soundTab],
  state: ['State', stateTab],
  rules: ['Rules', rulesTab],
  notes: ['Notes', notesTab],
  exports: ['Exports', exportsTab],
  tools: ['Tools', toolsTab],
  compare: ['Compare', compareTab],
};
/** [0]: this browser; then the opened exports */
const sources = [];
let shown = { tab: 'overview', view: null };

const app = {
  d: null,
  vods: [],
  vodByKey: new Map(),
  archive: [],
  sources: () => sources.filter(Boolean),
  /** - (findings' filters name the VOD's folder `vod`, like the Trace tab does.) */
  go(tab, filter, words) {
    show(tab, filter === undefined ? null : filter, words);
    scrollTo(0, 0);
  },
  openVod(key, say) {
    show('vod', key);
    scrollTo(0, 0);
    if (say && shown.view.say) shown.view.say(say);
  },
  openRun(key) {
    show('run', key);
    scrollTo(0, 0);
  },
  show: (tab) => show(tab, null),
  compared: () => {
    const at = sources.indexOf(whole());
    return at > 0 ? [sources[0], app.d] : [sources[1], app.d];
  },
  // Another open log, to draw behind this one.
  behind: () => {
    const x = sources.length > 1 ? app.compared()[0] : null;
    return (
      x && {
        name: x.name,
        traces: x.traces,
        archive: x.live ? archiveOf(x) : x.archiveList || (x.archiveList = archiveOf(x)),
      }
    );
  },
  filters: {},
  canNote: () => whole().live,
  noted: (notes) => {
    whole().notes = app.d.notes = notes;
  },
  exportOnly: (asked) => exportBox(app, whole(), asked, exported),
  openKept: async (x) => {
    await openExport(x.name, await readZip(await zipOf(x.id)));
    await setOpen(x.id, true);
  },
  setPeriod: (p) => setPeriod(p),
  async reload(then) {
    await load(false);
    if (then) then();
  },
  banner: faultBanner,
};

/** The whole log behind what is shown, when only a period of it is. */
const whole = () => (app.d && app.d.base) || app.d;
/** Makes `d` the data shown: its VODs, archive and the rest are read from it. */
function use(d) {
  app.d = d;
  d.vodByKey = app.vodByKey = new Map();
  app.vods = vodList(d);
  for (const v of app.vods) if (v.key) app.vodByKey.set(v.key, v);
  app.archive = archiveOf(d, app.vods);
}

// Tabs. The address keeps the one shown (and the VOD or run), for a reload.
// Pages of one thing: the tab they belong to
const PAGES = {
  vod: ['vods', vodPage],
  run: ['runs', runPage],
  rundiff: ['runs', runDiffPage],
  channel: ['channels', channelPage],
  moment: ['timeline', momentPage],
};
/** Opens a tab (with `arg`: a VOD, a run…). */
function show(tab, arg = null, extra) {
  if (!PAGES[tab] && !TABS[tab]) tab = 'overview';
  if (tab === 'compare' && sources.length < 2) tab = 'overview';
  const view = PAGES[tab] ? PAGES[tab][1](app, arg) : TABS[tab][1](app, arg, extra);
  shown = { tab, arg, view };
  $('main').replaceChildren(view.el);
  if (view.refresh && (tab === 'log' || tab === 'trace'))
    requestAnimationFrame(() => dispatchEvent(new Event('resize')));
  const hash = PAGES[tab]
    ? `#${tab}=${encodeURIComponent(arg)}`
    : tab === 'trace' && arg
      ? `#trace=${encodeURIComponent(JSON.stringify(arg))}`
      : `#${tab}`;
  if (location.hash !== hash) history.pushState(null, '', hash);
  tabs();
  covered();
}
/** The tab bar. */
function tabs() {
  const on = PAGES[shown.tab] ? PAGES[shown.tab][0] : shown.tab;
  $('tabs').replaceChildren(
    ...Object.entries(TABS)
      .filter(([k]) => k !== 'compare' || sources.length > 1)
      .map(([k, [title]]) =>
        el(
          'button',
          {
            type: 'button',
            'data-tab': k,
            class: k === on ? 'on' : '',
            'aria-current': k === on ? 'page' : null,
            onclick: () => app.go(k),
          },
          title,
        ),
      ),
  );
}
/** What time the page is about, on every tab. */
function covered() {
  const { d } = app,
    c = d.cut,
    first = Math.min(...d.stats.map((s) => s.first).filter(Boolean), ...d.bg.slice(0, 1).map((l) => l.t)),
    to = c ? (c.to === Infinity ? d.now : c.to) : d.live ? Date.now() : d.now,
    from = c && c.from ? c.from : first;
  fill(
    $('covered'),
    Number.isFinite(from)
      ? `${when(from)} to ${d.live && !c ? 'now' : when(to)}, ${span(Math.max(0, to - from))}`
      : 'Nothing recorded',
  );
}
/**
 * Opens what the address says: a tab, or a search (a search has an address of
 * its own). Anything else isn't one of ours.
 */
function fromHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (/^trace=\{/.test(h)) {
    try {
      show('trace', JSON.parse(h.slice(6)));
      return;
    } catch (e) {}
  }
  const [page, ...rest] = h.split('='),
    arg = rest.join('=');
  if (!PAGES[page]) show(h || 'overview');
  else if (page === 'vod' && !app.vodByKey.has(arg)) show('vods');
  else show(page, arg);
}
addEventListener('popstate', () => {
  if (app.d) fromHash();
});

/** Header. */
function header() {
  const { d } = app;
  $('notDev').hidden = d.dev;
  $('pageError').hidden = !d.error;
  $('pageError').textContent = d.error;
  $('meta').textContent =
    `${d.version || ''} · ${d.live ? `loaded ${when(d.now)}` : `exported ${new Date(d.now).toLocaleString()}`}`;
  $('source').hidden = sources.length < 2;
  $('source').replaceChildren(...sources.map((s, i) => el('option', { value: String(i) }, s.name)));
  $('source').value = String(sources.indexOf(whole()));
  const live = whole().live;
  $('notLive').hidden = live;
  if (!live)
    fill(
      $('notLive'),
      `You are looking at an export (${whole().name}), not at this browser. `,
      link('Close it', closeExport),
      ' · ',
      link('Compare it', () => app.go('compare')),
      exportFacts(whole()),
    );
  periodBar();
  for (const id of ['refresh', 'clear', 'clearAll', 'record']) $(id).hidden = !live;
  $('liveLabel').hidden = !d.live;
  if (!d.live) $('livebar').hidden = true;
  faultBanner();
}
let faultTimer = null;
/** Shows or hides the banner of the faults being simulated. */
function faultBanner() {
  const f = sources[0] && sources[0].faults;
  const on = f && f.until > Date.now() ? Object.keys(FAULTS).filter((k) => f[k]) : [];
  clearTimeout(faultTimer);
  $('faultsOn').hidden = !on.length;
  if (!on.length) return;
  $('faultsOn').replaceChildren(
    `Failures are being made up: ${on.map((k) => FAULTS[k][0].toLowerCase()).join(', ')}. Off by themselves at ${when(f.until)}. `,
    link('Turn off now', async () => {
      sources[0].faults = null;
      await api.storage.local.set({ devFaults: null });
      faultBanner();
      if (shown.tab === 'tools') show('tools');
    }),
  );
  faultTimer = setTimeout(
    () => {
      faultBanner();
      if (shown.tab === 'tools') show('tools');
    },
    f.until - Date.now() + 500,
  );
}

/** - (clears the toolbar icon's mark) */
async function load(redraw = true) {
  $('refresh').disabled = true;
  $('refresh').textContent = 'Loading…';
  const d = await loadLive();
  const was = sources[0];
  sources[0] = d;
  if (app.d && app.d.base === was) {
    await setPeriod({ from: app.d.cut.from, to: app.d.cut.to === Infinity ? 0 : app.d.cut.to }, d);
  } else if (!app.d || app.d === was) {
    use(d);
    header();
    if (redraw) {
      if (shown.view) show(shown.tab, shown.arg);
      else fromHash();
    }
  }
  $('refresh').disabled = false;
  $('refresh').textContent = 'Refresh';
  api.storage.local.set({ devAlertsSeen: Date.now() });
}

/** Exports. */
async function openExport(name, files) {
  const d = fromParts(readExport(files, name));
  sources.push(d);
  use(d);
  shown.view = null;
  header();
  show('overview');
}
/**
 * Opens exports (zips or folders). Each is kept, so it is still there after a
 * reload; with no room, it is only open now.
 */
async function openExports(items) {
  for (const item of items) {
    const name = (item.name || 'export').replace(/\.zip$/, '');
    $('open').disabled = true;
    $('open').textContent = 'Opening…';
    try {
      const files = await filesOf(item);
      await openExport(name, files);
      try {
        await keep({
          name,
          zip: item.arrayBuffer
            ? new Uint8Array(await item.arrayBuffer())
            : await makeZip([...files].map(([n, data]) => ({ name: n, data }))),
          kind: 'opened',
          open: true,
        });
      } catch (e) {}
    } catch (e) {
      $('pageError').hidden = false;
      $('pageError').textContent = `${name} can't be opened: ${e.message}`;
    }
    $('open').disabled = false;
    $('open').textContent = 'Open an export…';
  }
}
/** Those open when the page was closed. */
async function reopen() {
  for (const x of await listKept().catch(() => []))
    if (x.open && !sources.some((d) => d && d.name === x.name))
      try {
        sources.push(fromParts(readExport(await readZip(await zipOf(x.id)), x.name)));
      } catch (e) {
        setOpen(x.id, false).catch(() => {});
      }
  if (sources.length > 1) {
    header();
    tabs();
  }
}
/** Closes the export opened, back to the live data. */
function closeExport() {
  const d = whole();
  sources.splice(sources.indexOf(d), 1);
  listKept()
    .then((all) => Promise.all(all.filter((x) => x.name === d.name && x.open).map((x) => setOpen(x.id, false))))
    .catch(() => {});
  use(sources[0]);
  header();
  show('overview');
}
$('open').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const files = [...$('file').files];
  await openExports(files);
  $('file').value = '';
});
addEventListener('dragover', (e) => {
  e.preventDefault();
});
addEventListener('drop', (e) => {
  e.preventDefault();
  const list = [...((e.dataTransfer && e.dataTransfer.items) || [])].filter((x) => x.kind === 'file');
  openExports(list.map((x) => (x.webkitGetAsEntry && x.webkitGetAsEntry()) || x.getAsFile()));
});
$('source').addEventListener('change', () => {
  use(sources[Number($('source').value)]);
  header();
  show('overview');
});

// Only a period, or the log as it was at some time: cut from the whole.
// (src/dev/analysis/slice.js), so every tab works on it.
let cutTurn = 0;
/** Shows only a period of the data. */
async function setPeriod(p, base = whole()) {
  const mine = ++cutTurn;
  if (!p || !(p.from || p.to)) {
    use(base);
    header();
    show(shown.tab, shown.arg);
    return;
  }
  $('periodSay').textContent = 'Reading…';
  try {
    if (!base.everything)
      base.everything = base.live
        ? (
            await allTraces(readPage, (n) => {
              $('periodSay').textContent = `Reading… ${num(n)}`;
            })
          ).concat(base.lines)
        : base.traces.concat(base.lines);
    if (mine !== cutTurn) return;
    const d = fromParts(sliceOf(base, base.everything, { from: p.from || 0, to: p.to || Infinity }));
    Object.assign(d, {
      base,
      dev: base.dev,
      parts: base.live ? null : d.parts,
      missing: [],
      page: base.page,
      error: base.error,
    });
    if (base.live) d.answerTexts = base.answerTexts;
    use(d);
    header();
    show(PAGES[shown.tab] && shown.tab === 'vod' && !app.vodByKey.has(shown.arg) ? 'vods' : shown.tab, shown.arg);
    $('periodSay').textContent = '';
  } catch (e) {
    $('periodSay').textContent = `This time can't be shown: ${e.message}`;
  }
}
let periodOpen = false;
/** The bar to pick the period shown. */
function periodBar() {
  const c = app.d.cut,
    on = !!c,
    base = whole(),
    end = base.live ? Date.now() : base.now;
  $('period').hidden = !on && !periodOpen;
  $('time').setAttribute('aria-pressed', String(on));
  if ($('period').hidden) return;
  const from = timeInput('From', on ? c.from : end - 36e5),
    to = timeInput('To', on && c.to !== Infinity ? c.to : end),
    go = () => setPeriod({ from: timeOf(from), to: timeOf(to) + 59999 }),
    quick = (h) => link(h < 24 ? plural(h, 'hour') : plural(h / 24, 'day'), () => setPeriod({ from: end - h * 36e5 }));
  /** As it was: everything up to a moment, moved with a slider. */
  const first = Math.min(...base.stats.map((s) => s.first).filter(Boolean), end - 6e4),
    back = el('input', {
      type: 'range',
      min: '0',
      max: '1000',
      value: String(on && !c.from && c.to !== Infinity ? Math.round((1000 * (c.to - first)) / (end - first)) : 1000),
      'aria-label': 'The log as it was at',
    }),
    at = el('output'),
    timeAt = () => first + (Number(back.value) / 1000) * (end - first);
  const tell = () => {
    at.textContent = when(timeAt());
  };
  back.addEventListener('input', tell);
  back.addEventListener('change', () => setPeriod(back.value === '1000' ? null : { to: Math.round(timeAt()) }));
  tell();
  fill(
    $('period'),
    el('b', null, !on ? 'Pick a time' : c.from ? 'Only a period' : `As it was at ${when(c.to)}`),
    el(
      'span',
      { class: 'row-actions' },
      from,
      'to',
      to,
      el('button', { type: 'button', onclick: go }, 'Show'),
      'or the last',
      quick(1),
      quick(6),
      quick(24),
      quick(72),
    ),
    el(
      'label',
      { class: 'back', title: "What was known at that time. Settings, and what was never dated, are today's." },
      'As it was at',
      back,
      at,
    ),
    el(
      'span',
      { class: 'row-actions' },
      on
        ? link('Back to everything', () => {
            periodOpen = false;
            setPeriod(null);
          })
        : link('Close', () => {
            periodOpen = false;
            periodBar();
          }),
      on
        ? link('Export it', () =>
            app.exportOnly({ from: c.from, to: c.to === Infinity ? undefined : c.to, title: 'This period' }),
          )
        : null,
    ),
    el('span', { id: 'periodSay', role: 'status', class: 'muted' }),
  );
}
$('time').addEventListener('click', () => {
  if (app.d.cut) setPeriod(null);
  else {
    periodOpen = !periodOpen;
    periodBar();
  }
});
dragToZoom((what, p) => {
  if (what === 'period') setPeriod(p);
  else if (what === 'lines') app.go('trace', { since: p.from, until: p.to });
  else app.exportOnly(Object.assign({ title: 'The time picked' }, p));
});
pictureButton();

/** The export box, and recording: from the button to its second click. */
const exported = async (x) => {
  const d = sources[0];
  if (!x.whole || !whole().live) return;
  d.lastExport = { at: d.now, version: d.version, problems: marksOf(findings(d)) };
  await api.storage.local.set({ devLastExport: d.lastExport });
  show(shown.tab, shown.arg);
};
// Export: the live data is loaded again first (the newest log, runs and
// saved VODs).
$('export').addEventListener('click', async () => {
  if (whole().live) {
    $('export').disabled = true;
    await load(false);
    $('export').disabled = false;
  }
  app.exportOnly(
    app.d.cut
      ? { from: app.d.cut.from, to: app.d.cut.to === Infinity ? undefined : app.d.cut.to, title: 'The period shown' }
      : {},
  );
});
let recording = 0,
  recordTimer = null;
/** Draws the Record button, with how long it has been recording. */
function recordButton() {
  clearInterval(recordTimer);
  const draw = () => {
    $('record').textContent = recording ? `Stop recording (${span(Date.now() - recording)})` : 'Record';
  };
  $('record').classList.toggle('on', !!recording);
  draw();
  if (recording) recordTimer = setInterval(draw, 1000);
}
// Record: a second click exports what happened since the first, after 1.5 s
// (the last lines are on their way).
$('record').addEventListener('click', async () => {
  if (!recording) {
    recording = Date.now();
    await api.storage.local.set({ devRecord: recording });
    recordButton();
    return;
  }
  const from = recording;
  recording = 0;
  await api.storage.local.set({ devRecord: 0 });
  recordButton();
  $('record').disabled = true;
  await new Promise((ok) => setTimeout(ok, 1500));
  await load(false);
  $('record').disabled = false;
  app.exportOnly({ from, to: Date.now(), title: `What was recorded, ${span(Date.now() - from)}` });
});
api.storage.local.get({ devRecord: 0, devFilters: {} }).then((x) => {
  recording = x.devRecord;
  app.filters = x.devFilters;
  recordButton();
});
const openPalette = palette(() =>
  paletteItems(
    app,
    Object.entries(TABS)
      .filter(([k]) => k !== 'compare' || sources.length > 1)
      .map(([k, [t]]) => [k, t]),
    [
      { kind: 'Do', text: 'Export', run: () => $('export').click() },
      { kind: 'Do', text: 'Open an export', run: () => $('open').click() },
      { kind: 'Do', text: recording ? 'Stop recording' : 'Record', run: () => $('record').click() },
      { kind: 'Do', text: 'Show only a period, or the log as it was', run: () => $('time').click() },
      { kind: 'Do', text: 'Refresh', run: () => load() },
      ...(whole().live ? [] : [{ kind: 'Do', text: 'Close this export', run: closeExport }]),
    ],
    runsOf(app.d)
      .filter((r) => r.isRun && r.phases.length)
      .reverse()
      .slice(0, 200),
  ),
);
$('find').addEventListener('click', openPalette);

$('refresh').addEventListener('click', () => load());
$('clear').addEventListener('click', async () => {
  if (
    !(await confirmBox({
      title: 'Clear the logs?',
      text: "This empties the log, the traces, Twitch's answers, the auto-save run history, the mute watch's timelines and what the tools found. Saved audio, the VODs' check history, and what the graphs over weeks are made of stay.",
      button: 'Clear logs',
    }))
  )
    return;
  await api.storage.local.set({
    devBgLog: [],
    devAnswers: [],
    devRuns: [],
    devMuteWatch: {},
    devSelections: [],
    devAlerts: {},
    devLife: null,
    devSnapshots: [],
    devLastExport: null,
    devKnown: {},
    devRecord: 0,
  });
  const r = await askMenu(ACTION_DEVLOG_CLEAR, null, true);
  await load();
  if (!r || r.error) {
    $('pageError').hidden = false;
    $('pageError').textContent = "Only the background's part was emptied: the Twitch tab didn't answer.";
  }
});

// Everything as on the first day: all saved audio, VOD and auto-save history,
// logs, graphs, notes and kept exports go. Settings, auto-save channels, rules,
// saved searches, and alert / automatic-export switches stay.
$('clearAll').addEventListener('click', async () => {
  if (
    !(await confirmBox({
      title: 'Clear everything?',
      text: "This removes all saved audio (pinned VODs included), every VOD's check and auto-save history, watched progress, all logs, graphs, notes and kept exports, as if the extension had never recorded anything. It can't be undone: if Twitch has already deleted the original sound, those VODs will be muted again. Your settings, auto-save channels, rules and saved searches stay.",
      button: 'Clear everything',
    }))
  )
    return;
  $('clearAll').disabled = true;
  clearTimeout(liveTimer);
  clearInterval(recordTimer);
  recording = 0;
  recordButton();
  const failed = [];
  try {
    await clearKept();
  } catch (e) {
    failed.push('the kept exports');
  }
  const r = await askBackground({ vu: 'devClearAll' });
  if (!r || r.error) failed.push(`the background's data (${(r && r.error) || 'no answer'})`);
  else if (!r.ok)
    failed.push(
      `twitch.tv's storage: saved audio, check history and the page's logs (${r.tabError || "the Twitch tab didn't answer"})`,
    );
  $('clearAll').disabled = false;
  if (!failed.length) {
    history.replaceState(null, '', '#overview');
    location.reload();
    return;
  }
  await load();
  if (liveOn()) poll();
  $('pageError').hidden = false;
  $('pageError').textContent = `Not everything was emptied. Still there: ${failed.join(', ')}.`;
});

// Live view: new lines every 2 s, only while this page is in front. It.
// never opens a Twitch tab, and doesn't keep the extension's own one open.
let lastId = 0,
  liveTimer = null,
  polling = false;
/** (after a failure: less often) */
const LIVE_MS = 2000,
  LIVE_RETRY_MS = 15000;
/** Whether the page follows the live data now. */
const liveOn = () => $('live').checked && !document.hidden && app.d && app.d.live;
/** The bar of the live data: its state and newest problem. */
function liveBar(tabsNow, problem) {
  const jobs = new Map();
  let checks = 0,
    saves = 0,
    held = 0;
  for (const t of tabsNow) {
    checks += t.checks.running;
    saves += t.saves.running;
    held += t.heldBytes;
    for (const j of t.jobs)
      if (j.auto || j.current) {
        const k = `${j.vod} ${j.q} ${t.instance}`;
        jobs.set(k, Object.assign({ where: t.where }, j));
      }
  }
  const doing = (j) =>
    j.room
      ? 'waiting for room'
      : j.compressing
        ? `compressing ${j.compressDone || 0}/${j.compressTotal || '?'}`
        : j.checked < j.muted && !j.finished
          ? `checking ${j.checked}/${j.muted}`
          : j.saving
            ? `saving ${j.saved}/${j.restorable}`
            : `${j.restorable}/${j.muted} restorable, ${j.saved} saved`;
  const active = [...jobs.values()]
    .filter((j) => j.auto || j.saving || j.compressing || j.checked < j.muted)
    .concat([...jobs.values()].filter((j) => !(j.auto || j.saving || j.compressing || j.checked < j.muted)))
    .slice(0, 6);
  $('livebar').hidden = false;
  $('livebar').replaceChildren(
    el('b', null, 'Now'),
    problem
      ? el('span', null, problem)
      : el('span', null, `${checks} check(s) and ${saves} download(s) running, ${size(held)} of 45 MB held`),
    ...tabsNow
      .filter((t) => t.compress)
      .slice(0, 1)
      .map(({ compress: c }) =>
        el(
          'span',
          { class: 'job' },
          link(`${(app.vodByKey.get(c.vod) || {}).channel || 'VOD'} (auto-save)`, () => app.openVod(c.vod)),
          ` ${squeezed(c)}`,
        ),
      ),
    ...active.map((j) =>
      el(
        'span',
        { class: 'job' },
        link(`${j.channel || (app.vodByKey.get(j.vod) || {}).channel || 'VOD'}${j.auto ? ' (auto-save)' : ''}`, () =>
          app.openVod(j.vod),
        ),
        ` ${doing(j)}`,
      ),
    ),
  );
}
/**
 * Asks for the new lines. The runs' progress isn't in any line: the page is
 * drawn again while one goes on, and once after.
 */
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
    const busy = r.tabs.some((t) => t.compress || t.jobs.some((j) => (j.auto && !j.finished) || j.saving));
    const moving = busy || (app.live && app.live.busy);
    app.live = { at: Date.now(), tabs: r.tabs, steps: r.steps, busy };
    if (!first && r.lines.length) addLines(r.lines, r.stats || []);
    if (app.d === sources[0]) {
      if (moving && PAGES.run[0] === (PAGES[shown.tab] || [shown.tab])[0]) shown.view.refresh();
      else if (shown.view.tick) shown.view.tick();
    }
  } catch (e) {
    wait = LIVE_RETRY_MS;
    liveBar(
      [],
      /no Twitch tab/.test(e.message)
        ? 'No Twitch tab is open: nothing can run in one.'
        : `Nothing to show: ${e.message}.`,
    );
  }
  polling = false;
  if (liveOn()) liveTimer = setTimeout(poll, wait);
}
/** Adds new log lines to the data shown. */
function addLines(lines, stats) {
  const d = sources[0];
  d.now = Date.now();
  d.lines = d.lines.concat(lines.filter((l) => l.level !== 'trace'));
  setStats(d, stats);
  use(d);
  if (shown.view.add) shown.view.add(markSleep(lines, sleepsOf(d)), matcher);
  else if (shown.view.live) shown.view.refresh();
}
$('live').addEventListener('change', () => {
  lastId = 0;
  $('livebar').hidden = !$('live').checked;
  if ($('live').checked) load().then(poll);
  else clearTimeout(liveTimer);
});
document.addEventListener('visibilitychange', poll);

/** The background's lines and runs show as they come. */
const FIELDS = {
  devBgLog: ['bg', []],
  devAnswers: ['answers', []],
  devRuns: ['runs', []],
  devMuteWatch: ['muteWatch', {}],
  devSelections: ['selections', []],
  autoState: ['autoState', {}],
  devFaults: ['faults', null],
  devLife: ['life', {}],
  watchedVods: ['watched', {}],
  devArchive: ['archive', {}],
  devSpace: ['space', []],
  devAwake: ['awake', []],
  devSnapshots: ['snapshots', []],
  devNotes: ['notes', {}],
  devKnown: ['known', {}],
};
let drawTimer = null;
// The background's state changed: drawn again (auto-save's records and the
// mute watch change the VOD list).
api.storage.onChanged.addListener((changes, area) => {
  const d = sources[0];
  if (area !== 'local' || !d) return;
  const old = d.bg;
  const names = Object.keys(changes).filter((k) => FIELDS[k]);
  if (changes.devAlerts && changes.devAlerts.newValue && !document.hidden)
    api.storage.local.set({ devAlertsSeen: Date.now() });
  if (!names.length) return;
  for (const k of names) d[FIELDS[k][0]] = changes[k].newValue ?? FIELDS[k][1];
  if (changes.devFaults) faultBanner();
  if (app.d !== d) return;
  if (changes.autoState || changes.devMuteWatch) use(d);
  if (changes.devBgLog && shown.view && shown.view.add) {
    const from = old.length ? old[old.length - 1].t : 0;
    shown.view.add(
      d.bg.filter((l) => l.t > from),
      matcher,
    );
  } else if (shown.view && shown.view.live && (changes.devRuns || changes.devBgLog)) {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(() => {
      if (shown.view.live) shown.view.refresh();
    }, 400);
  }
});

load().then(reopen);
