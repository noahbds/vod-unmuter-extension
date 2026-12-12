// Dev page: the Overview, Auto-save runs, Channels, Storage, Tools and
// Compare tabs. (Log and Trace: dev-lines.js. VODs: dev-vods.js.)
import { api } from './shared.js';
import { channels, findings, KEEPS, RULES, runsOf, totals } from '../src/dev/findings.js';
import { badge, bars, card, el, link, muted, num, qualityName, size, span, table, vodName, when } from './dev-ui.js';
import { runTool } from './dev-data.js';

const LEVEL = { 3: ['Serious', 'bad'], 2: ['Look', 'warn'], 1: ['Note', ''] };
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '');
// One tab per open page shows the tool's progress, others its result.
const progress = (t) => (t.total ? `${t.done} of ${t.total}…` : `${span(Date.now() - t.at)}…`);

// ---- Overview
export function overviewTab(app) {
  const { d } = app;
  const box = el('div');
  const draw = () => {
    const list = findings(d), t = totals(d);
    const serious = list.filter((f) => f.level === 3).length, look = list.filter((f) => f.level === 2).length;
    const lastRun = d.runs.filter((r) => r.result).pop();
    const open = (f) => (f.filter ? app.go('trace', Object.assign({}, f.filter, f.filter.minMs ? { minMs: f.filter.minMs } : null)) : f.tab === 'vod' ? app.openVod(f.vod) : app.go(f.tab, f.result));
    box.replaceChildren(
      el('section', { class: 'cards', id: 'summary' },
        card('Problems', serious + look ? `${serious} serious, ${look} to look at` : 'None', `${list.length - serious - look} note(s)`, serious ? 'bad' : look ? 'warn' : 'good'),
        card('Last auto-save run', lastRun ? (d.live ? `${span(Date.now() - lastRun.at)} ago` : when(lastRun.at)) : 'None', lastRun ? lastRun.result : 'none recorded'),
        card('Saved sound', size(t.saved.bytes), `${num(t.saved.parts)} parts of ${num(t.saved.vods)} VODs`),
        card('Downloaded', size(t.bytes), `${num(t.requests)} requests, ${num(t.vods)} VODs`),
        card('Time per request', t.ms.median === null ? 'None' : span(t.ms.median), t.ms.slow === null ? '' : `slowest 5%: over ${span(t.ms.slow)}`)),
      el('h2', null, 'Problems found'),
      list.length ? el('ul', { class: 'findings', id: 'findings' }, list.map((f) => {
        const v = f.vod && app.vodByKey.get(f.vod);
        return el('li', null, badge(...LEVEL[f.level]), el('div', null, el('b', { title: f.about }, f.title), el('span', null, ` ${f.text}`),
          el('div', { class: 'muted' }, [f.at ? when(f.at) : '', f.about].filter(Boolean).join(' · '))),
        el('div', { class: 'row-actions' }, v ? link(`${v.channel || 'VOD'}${v.streamedAt ? ' ' + new Date(v.streamedAt).toLocaleDateString() : ''}`, () => app.openVod(f.vod), 'Open this VOD') : null, f.filter || f.tab ? link('Show', () => open(f)) : null));
      })) : muted('Nothing wrong in this log.'),
      el('p', { class: 'muted' }, `${RULES.length} rules looked at ${num(t.lines + d.bg.length)} lines. The log keeps 7 days.`),
      el('div', { class: 'cols' },
        el('section', null, el('h2', null, 'Downloaded, by quality'), bars(Object.entries(t.bytesBy).sort((a, b) => b[1] - a[1]).map(([q, b]) => ({ label: qualityName(q), value: b, text: `${size(b)}  ${pct(b, t.bytes)}` })))),
        el('section', null, el('h2', null, 'Parts saved from'), Object.keys(t.savedFrom).length ? bars(Object.entries(t.savedFrom).sort((a, b) => b[1] - a[1]).map(([q, n]) => ({ label: qualityName(q), value: n, text: num(n) }))) : muted('No part saved in this log.'))),
      el('h2', null, 'Requests, by kind'),
      table([
        ['Kind', ([k]) => k], ['Requests', ([, x]) => num(Object.values(x).reduce((a, b) => a + b, 0)), 'num'],
        ['Found', ([, x]) => num(x[200] || 0), 'num'], ['Deleted', ([, x]) => num((x[403] || 0) + (x[404] || 0) + (x[410] || 0)), 'num'],
        ['Busy', ([, x]) => num(Object.entries(x).reduce((n, [s, c]) => n + (+s === 429 || +s >= 500 ? c : 0), 0)), 'num'], ['Failed or cancelled', ([, x]) => num(x.error || 0), 'num'],
        ['Median', ([k]) => span((t.msBy[k] || {}).median), 'num'], ['Slowest 5%', ([k]) => span((t.msBy[k] || {}).slow), 'num'],
      ], Object.entries(t.kinds)),
      ...(t.play.total ? [el('h2', null, `How ${num(t.play.total)} muted parts were played`), bars(Object.entries(t.play.how).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => ({ label: k, value: n, text: num(n) })))] : []));
  };
  draw();
  return { el: box, refresh: draw, live: true };
}

// ---- Auto-save runs
const PHASES = [['other', 'Opening the VOD'], ['check', 'Checking'], ['save', 'Saving'], ['compress', 'Compressing']];
export function runsTab(app) {
  const box = el('div');
  let routine = false;
  const draw = () => {
    const runs = runsOf(app.d).reverse();
    const idle = (r) => r.isRun && !r.phases.length && !(r.work && r.work.length) && !(r.gap > 50 * 6e4) && !/skipped|error|^saving/.test(r.result || '');
    const shown = runs.filter((r) => routine || !idle(r));
    const toggle = el('input', { type: 'checkbox' });
    toggle.checked = routine;
    toggle.addEventListener('change', () => { routine = toggle.checked; draw(); });
    box.replaceChildren(
      el('div', { class: 'filters' }, el('label', null, toggle, ` Show also the ${num(runs.filter(idle).length)} run(s) with nothing to do`), el('span', { class: 'grow' }), el('span', { class: 'legend' }, PHASES.map(([k, t]) => el('span', null, el('i', { class: `sw ${k}` }), t)))),
      shown.length ? el('div', { id: 'runs' }, shown.map((r) => run(app, r))) : muted('No auto-save run recorded yet.'));
  };
  draw();
  return { el: box, refresh: draw, live: true };
}
function run(app, r) {
  if (!r.isRun) return el('div', { class: 'marker' }, el('span', { class: 't' }, when(r.at)), ` ${r.kind}${r.reason ? `: ${r.reason}` : ''}`);
  const start = r.phases.length ? Math.min(r.at, r.phases[0].start) : r.at, total = Math.max(1, r.end - start);
  const going = r.work && r.work.length && !r.finishedAt && !r.closedAt && Date.now() - r.at < 30 * 6e4 && app.d.live;
  const facts = [r.kind === 'alarm' ? 'every 20 min' : r.kind, r.ms != null ? `chosen in ${span(r.ms)}` : '', r.ver ? `version ${r.ver}` : ''].filter(Boolean).join(' · ');
  return el('div', { class: 'run' + (r.gap > 50 * 6e4 ? ' aftergap' : '') },
    r.gap > 50 * 6e4 ? el('div', { class: 'gap' }, `Nothing ran for ${span(r.gap)} before this, from ${when(r.at - r.gap)}${(r.inGap || []).length ? ` (meanwhile: ${r.inGap.map((x) => `${x.kind} ${when(x.at)}`).join(', ')})` : ': computer asleep or off, or the browser closed'}`) : null,
    el('div', { class: 'run-head' }, el('b', null, when(r.at)), el('span', null, r.result || (going ? 'running' : 'started')), el('span', { class: 'grow' }),
      el('span', { class: 'muted' }, facts), r.phases.length || r.finishedAt ? el('b', null, going ? 'still running' : `took ${span(r.end - r.at)}`) : null),
    r.phases.length ? el('div', { class: 'gantt' }, r.phases.map((p) => {
      const parts = [['other', Math.max(0, p.ms - p.check - p.save - p.compress)], ['check', p.check], ['save', p.save], ['compress', p.compress]];
      return [link(`${p.channel || ''} ${p.vodId || ''}`.trim(), () => app.openVod(p.vod), p.title),
        el('span', { class: 'lane' }, el('i', { class: 'wait', style: `width:${(100 * (p.start - start)) / total}%` }), parts.filter(([, ms]) => ms > 0).map(([k, ms]) => el('i', { class: `sw ${k}`, style: `width:${(100 * ms) / total}%`, title: `${PHASES.find((x) => x[0] === k)[1]}: ${span(ms)}` }))),
        el('span', { class: 'num' }, p.ok ? `${p.restorable ? `${p.saved || 0}/${p.restorable} saved` : p.muted ? `all ${p.muted} deleted` : 'nothing muted'}, ${span(p.ms)}` : `failed: ${p.error}`)];
    }), r.compressedAt - r.finishedAt > 1000 ? [el('span', null, 'Then, all VODs'), el('span', { class: 'lane' }, el('i', { class: 'wait', style: `width:${(100 * Math.max(0, r.finishedAt - start)) / total}%` }), el('i', { class: 'sw compress', style: `width:${(100 * (r.compressedAt - r.finishedAt)) / total}%`, title: `Compressing: ${span(r.compressedAt - r.finishedAt)}` })), el('span', { class: 'num' }, `compressed in ${span(r.compressedAt - r.finishedAt)}`)] : null) : null,
    r.settings || r.selection ? el('details', null, el('summary', null, [r.selection ? `Why each of ${r.selection.length} recent VODs was taken or left` : '', r.settings ? 'settings used' : ''].filter(Boolean).join(', ')),
      r.selection ? table([['Channel', (x) => x.channel], ['VOD', (x) => x.vodId], ['Ended', (x) => (x.live ? 'live' : when(Date.parse(x.endedAt)))], ['Muted', (x) => (x.muted == null ? '?' : `${x.muted} s`), 'num'], ['Decision', (x) => (/^to save/.test(x.why) ? el('b', null, x.why) : x.why)]], r.selection.slice().sort((a, b) => /^to save/.test(b.why) - /^to save/.test(a.why))) : null,
      r.settings ? el('pre', null, JSON.stringify(r.settings, null, 1)) : null) : null);
}

// ---- Channels
export function channelsTab(app) {
  const list = channels(app.d);
  const sorts = { risk: ['Most at risk', (a, b) => b.risk - a.risk || b.last - a.last], bytes: ['Most downloaded', (a, b) => b.bytes - a.bytes], lost: ['Most lost', (a, b) => b.lost + b.gone - a.lost - a.gone], name: ['Name', (a, b) => a.name.localeCompare(b.name)] };
  const box = el('div'), pick = el('select', { 'aria-label': 'Sort by' }, Object.entries(sorts).map(([k, [t]]) => el('option', { value: k }, t)));
  const looks = (c) => {
    const marks = c.checks.length ? c.checks.slice(-12).map((x) => [x.hours, x.left, x.of]) : c.looks.slice(-12).map((x) => [x.hours, x.there ? 1 : 0, 1]);
    return marks.length ? el('span', { class: 'looks' }, marks.map(([h, left, of]) => el('span', { class: left === 0 ? 'none' : left < of ? 'some' : 'all', title: `${h} h after the stream: ${of > 1 ? `${left} of ${of} parts` : left ? 'still there' : 'nothing'} left` }, `${Math.round(h)}h ${of > 1 ? pct(left, of) : left ? 'yes' : 'no'}`))) : '';
  };
  const draw = () => box.replaceChildren(el('div', { class: 'filters' }, 'Sort by', pick, el('span', { class: 'muted' }, 'Each mark: hours after the stream, and how much of the muted sound Twitch still had.')),
    list.length ? table([
      ['Channel', (c) => c.name], ['Its sound', (c) => badge(KEEPS[c.keeps], { none: 'bad', short: 'warn', long: 'good' }[c.keeps])], ['What checks found', looks],
      ['VODs', (c) => num(c.vods), 'num'], ['Muted parts', (c) => num(c.muted), 'num'], ['Saved', (c) => num(c.saved), 'num'], ['Lost', (c) => num(c.lost), 'num'], ['All deleted', (c) => num(c.gone), 'num'], ['Downloaded', (c) => size(c.bytes), 'num'],
    ], list.slice().sort(sorts[pick.value][1]), { onrow: (c) => app.go('vods', null, c.login) }) : muted('No channel yet.'));
  pick.addEventListener('change', draw);
  draw();
  return { el: box, refresh: () => app.show('channels') };
}

// ---- Storage
export function storageTab(app) {
  const { d } = app;
  const box = el('div'), out = el('div', { id: 'storage' }), state = el('span', { class: 'muted' });
  const last = d.tools.filter((t) => t.tool === 'storage check' && t.result).pop();
  const draw = (t) => {
    const r = t.result;
    const used = [['Saved sound', r.audio.bytes], ['Dev log', r.devLog.bytes], ['Remembered deletions', r.gone.bytes], ['VOD records', r.records.bytes]];
    out.replaceChildren(
      el('section', { class: 'cards' }, card('Saved sound', size(r.audio.bytes), `${num(r.audio.parts)} parts, ${num(r.audio.vods)} VODs`), card('twitch.tv uses', r.usage === undefined ? 'Not told' : size(r.usage), r.quota ? `of ${size(r.quota)} the browser allows` : ''),
        card('Dev log', size(r.devLog.bytes), `${num(r.devLog.lines)} of 200,000 lines, about`), card('Health', r.problems.length ? `${r.problems.length} problem(s)` : 'No problem', r.read !== undefined ? `${num(r.read)} parts read` : 'sound not read', r.problems.length ? 'bad' : 'good')),
      r.problems.length ? el('ul', { class: 'findings' }, r.problems.map((p) => el('li', null, badge('Problem', 'bad'), el('div', null, p.kind ? [el('b', null, `${num(p.count)} ${p.kind}`), el('pre', null, p.examples.join('\n'))] : String(p))))) : '',
      el('h2', null, 'What takes room'), bars(used.map(([label, value]) => ({ label, value, text: size(value) }))),
      el('h2', null, 'Saved sound, by format'), bars(Object.entries(r.audio.formats).sort((a, b) => b[1].bytes - a[1].bytes).map(([k, f]) => ({ label: k, value: f.bytes, text: `${size(f.bytes)}, ${num(f.parts)} parts` }))),
      el('p', { class: 'muted' }, `${num(r.waiting.length)} VOD(s) waiting to be compressed · ${num(r.gone.files)} deleted files remembered for ${num(r.gone.vods)} VODs · ${r.persisted ? 'the browser promised to keep this storage' : 'the browser may clear this storage when the disk is full'} · checked ${when(t.at)}`));
  };
  const check = async (deep, button) => {
    button.disabled = true;
    try { const t = await runTool({ act: 'health', deep }, (x) => { state.textContent = `Reading ${progress(x)}`; }); d.tools.push(t); state.textContent = ''; draw(t); } catch (e) { state.textContent = `The check failed: ${e.message}`; }
    button.disabled = false;
  };
  const quick = el('button', { type: 'button', onclick: (e) => check(false, e.target) }, 'Check now');
  box.append(d.live ? el('div', { class: 'filters' }, quick, el('button', { type: 'button', onclick: (e) => check(true, e.target) }, 'Read every saved part'), state, el('span', { class: 'muted' }, 'Only looks, never changes anything.')) : '', out);
  if (last) draw(last); else if (d.live) check(false, quick); else out.append(muted('No storage check in this export.'));
  return { el: box };
}

// ---- Tools
export const FAULTS = { busy: ['Twitch is busy', 'Half of the extension\'s downloads answer 503. No request is sent for those.'], slow: ['Twitch is slow', 'Every download waits 3 s first.'], silent: ['Connections hang', 'One in eight never answers (dropped after 30 s).'], full: ['Storage is full', 'Saving a part answers "no room left".'] };
const FAULT_MINUTES = 10;
export function toolsTab(app) {
  const { d } = app;
  const box = el('div'), bench = el('div', { id: 'bench' }), state = el('span', { class: 'muted' });
  const rows = () => d.tools.filter((t) => t.tool === 'benchmark' && t.result).reverse();
  const browser = (ua) => (/Firefox\/(\d+)/.exec(ua || '') || /Chrome\/(\d+)/.exec(ua || '') || ['?'])[0].replace('/', ' ');
  const drawBench = () => bench.replaceChildren(rows().length ? table([
    ['When', (t) => when(t.at)], ['Browser', (t) => browser(t.userAgent)], ['Version', (t) => t.ver], ['Encoder', (t) => t.result.encoder], ['Cores', (t) => t.result.cores || '?', 'num'],
    ['One at a time', (t) => (t.result.runs[0] ? `${t.result.runs[0].msPerPart} ms/part` : ''), 'num'], ['Two at once', (t) => (t.result.runs[1] ? `${t.result.runs[1].msPerPart} ms/part` : ''), 'num'],
    ['Two is', (t) => (t.result.speedup ? el('b', null, `${t.result.speedup}× ${t.result.speedup >= 1 ? 'as fast' : '(slower)'}`) : t.result.error || ''), 'num'], ['Write', (t) => `${t.result.writeMsPerPart ?? '?'} ms`, 'num'], ['Read', (t) => `${t.result.readMsPerPart ?? '?'} ms`, 'num'],
  ], rows()) : muted('Not measured yet.'));
  const runBench = async (e) => {
    const b = e.target;
    b.disabled = true;
    try { d.tools.push(await runTool({ act: 'benchmark' }, (t) => { state.textContent = `Compressing ${progress(t)}`; })); state.textContent = ''; drawBench(); } catch (x) { state.textContent = `The benchmark failed: ${x.message}`; }
    b.disabled = false;
  };
  const on = d.faults && d.faults.until > Date.now() ? d.faults : {};
  const flip = async (k, value) => {
    const { devFaults } = await api.storage.local.get({ devFaults: null });
    const next = Object.assign({}, devFaults && devFaults.until > Date.now() ? devFaults : {}, { [k]: value });
    const any = Object.keys(FAULTS).some((x) => next[x]);
    d.faults = any ? Object.assign(next, { until: Date.now() + FAULT_MINUTES * 6e4 }) : null;
    await api.storage.local.set({ devFaults: d.faults });
    app.banner();
  };
  const alerts = el('input', { type: 'checkbox', id: 'alertsOn' });
  alerts.checked = !d.alertsOff;
  alerts.addEventListener('change', () => { d.alertsOff = !alerts.checked; api.storage.local.set({ devAlertsOff: d.alertsOff }); });
  box.append(
    el('h2', null, 'Benchmark'),
    el('p', { class: 'muted' }, 'Compresses the same 60 made-up parts one at a time, then two at once, and times the storage. None of your saved sound is read or changed.'),
    d.live ? el('div', { class: 'filters' }, el('button', { type: 'button', id: 'runBench', onclick: runBench }, 'Run the benchmark'), state) : '', bench);
  if (d.live) {
    box.append(
      el('h2', null, 'Failure switches'),
      el('p', { class: 'muted' }, `Make failures happen to see how the extension copes. Only its own downloads are touched, never the player's. They turn off after ${FAULT_MINUTES} min.`),
      el('div', { class: 'switches', id: 'faults' }, Object.entries(FAULTS).map(([k, [title, about]]) => { const c = el('input', { type: 'checkbox', value: k }); c.checked = !!on[k]; c.addEventListener('change', () => flip(k, c.checked)); return el('label', null, c, el('span', null, el('b', null, title), el('span', { class: 'muted' }, about))); })),
      el('h2', null, 'Alerts'), el('div', { class: 'switches' }, el('label', null, alerts, el('span', null, el('b', null, 'Mark the toolbar icon'), el('span', { class: 'muted' }, 'When the extension crashes, a request hangs or sound is lost. Opening this page clears it.')))));
  }
  const others = d.tools.filter((t) => t.tool !== 'benchmark').reverse().slice(0, 50);
  box.append(el('h2', null, 'Asked from this page'), others.length ? table([['When', (t) => when(t.at)], ['What', (t) => t.tool], ['VOD', (t) => { const v = app.vodByKey.get(t.vod); return v ? link(vodName(v).slice(0, 70), () => app.openVod(t.vod)) : t.vod || ''; }], ['Result', (t) => (t.error ? badge('Failed', 'bad') : t.state === 'running' ? 'running' : 'done')], ['Took', (t) => span(t.ms), 'num'], ['', (t) => t.error || '']], others) : muted('Nothing yet.'));
  drawBench();
  return { el: box };
}

// ---- Compare
export function compareTab(app) {
  const [a, b] = app.compared();
  const A = totals(a), B = totals(b);
  const fa = findings(a), fb = findings(b);
  const hours = (d) => { const s = d.stats.filter((x) => x.first); return s.length ? (Math.max(...s.map((x) => x.last)) - Math.min(...s.map((x) => x.first))) / 36e5 : 0; };
  const count = (list, id) => list.filter((f) => f.rule === id).reduce((n, f) => n + (f.count || 1), 0);
  const per = (n, d) => (d ? n / d : 0);
  const parts = (t) => Object.values(t.savedFrom).reduce((x, y) => x + y, 0);
  const rows = [
    ['Version', Object.keys(A.versions).join(', ') || a.version, Object.keys(B.versions).join(', ') || b.version],
    ['Time covered', span(hours(a) * 36e5), span(hours(b) * 36e5)],
    ['VODs', A.vods, B.vods, num], ['Requests', A.requests, B.requests, num], ['Downloaded', A.bytes, B.bytes, size],
    ['Parts saved', parts(A), parts(B), num], ['Downloaded per part saved', per(A.bytes, parts(A)), per(B.bytes, parts(B)), size], ['Requests per VOD', per(A.requests, A.vods), per(B.requests, B.vods), (n) => n.toFixed(0)],
    ...['check', 'save', 'play'].flatMap((k) => [[`${k}: median time`, (A.msBy[k] || {}).median || 0, (B.msBy[k] || {}).median || 0, span], [`${k}: slowest 5%`, (A.msBy[k] || {}).slow || 0, (B.msBy[k] || {}).slow || 0, span]]),
    ['Straight from check to saving', A.handed, B.handed, num], ['Downloads repeated', A.downloadsAgain, B.downloadsAgain, num],
    ['Longest wait for room', Math.max(0, ...a.stats.map((s) => s.gate.max)), Math.max(0, ...b.stats.map((s) => s.gate.max)), span],
    ...RULES.map((r) => [`Problem: ${r.title}`, count(fa, r.id), count(fb, r.id), num]).filter((r) => r[1] || r[2]),
  ];
  return { el: el('div', { id: 'compare' }, el('p', { class: 'muted' }, 'The two logs cover different times and VODs: compare the rates (per part, per VOD, time per request) before the totals.'), table([
    ['', (r) => r[0]], [a.name, (r) => (r[3] ? r[3](r[1]) : r[1]), 'num'], [b.name, (r) => (r[3] ? r[3](r[2]) : r[2]), 'num'], ['Change', (r) => (r[3] && r[1] ? `${r[2] >= r[1] ? '+' : '−'}${Math.abs(Math.round((100 * (r[2] - r[1])) / r[1]))}%` : ''), 'num'],
  ], rows)) };
}
