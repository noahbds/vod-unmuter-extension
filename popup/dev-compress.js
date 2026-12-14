// Dev page: the Compression tab. What it's doing now, down to the part and
// the step, what waits for it, how it ended after each run, where it stood
// still, the encoder's restarts, and every VOD compressed.
import { COMPRESS, runsOf } from '../src/dev/findings.js';
import { STALL_MS } from '../src/dev/stall.js';
import { compressBadge, runFacts, runKey, squeezed } from './dev-runs.js';
import { devAsk, runTool } from './dev-data.js';
import { badge, card, el, fill, link, long, muted, num, plural, size, span, table, when } from './dev-ui.js';

const TROUBLE = { restart: ['Started again', 'warn'], failed: ['Part left lossless', 'bad'], gaveUp: ['Given up until the next run', 'bad'] };
export const stepTable = (app, steps) => table([
  ['VOD', (x) => link((app.vodByKey.get(x.vod) || {}).channel || x.vod, () => app.openVod(x.vod))], ['Part', (x) => (typeof x.num === 'number' ? x.num : ''), 'num'], ['Step', (x) => x.step],
  ['For', (x) => span(x.ms), 'num'], ['', (x) => (!/^wait/.test(x.lane) && x.ms >= STALL_MS[0] ? badge('Stands still', 'bad') : '')],
], steps);

export function compressTab(app) {
  const { d } = app;
  const now = el('div', { id: 'compressNow' }), past = el('div'), say = el('span', { class: 'muted' });
  let waiting = null, locks = null, problem = '';
  const drawNow = () => {
    if (!d.live) return;
    const live = app.live && Date.now() - app.live.at < 20000 ? app.live : null;
    const steps = (live && live.steps) || [], at = live && (live.tabs.find((t) => t.compress) || {}).compress;
    const stuck = steps.some((x) => !/^wait/.test(x.lane) && x.ms >= STALL_MS[0]);
    fill(now, el('h2', null, 'Now'),
      el('section', { class: 'cards' },
        card('Compressing', steps.length ? (stuck ? 'Stands still' : 'Working') : live ? 'Nothing to do' : 'Not known', at ? squeezed(at) : live ? '' : 'turn Live on', stuck ? 'bad' : steps.length ? 'good' : ''),
        card('Waiting', waiting ? plural(waiting.length, 'VOD') : '…', waiting ? `${num(waiting.reduce((n, v) => n + v.parts, 0))} parts, ${size(waiting.reduce((n, v) => n + v.bytes, 0))}` : problem, waiting && waiting.length && !steps.length ? 'warn' : ''),
        card('Only one tab at a time', locks ? (locks.held.includes('vod-unmuter-compress') ? `Held, ${num(locks.pending.filter((l) => l === 'vod-unmuter-compress').length)} in line` : 'Free') : '…', 'the lock all Twitch tabs share')),
      steps.length ? stepTable(app, steps) : '',
      el('div', { class: 'filters' }, start, say),
      waiting && waiting.length ? table([['Channel', (v) => v.channel || v.vod], ['Title', (v) => v.title || '', 'title'], ['Saved parts', (v) => num(v.parts), 'num'], ['Size', (v) => size(v.bytes), 'num'], ['Waiting since', (v) => when(v.since)]], waiting, { onrow: (v) => app.openVod(v.vod) }) : '');
  };
  const read = async () => {
    try { const s = await devAsk({ act: 'state' }, { open: false, quiet: true }); waiting = s.waiting; locks = s.locks; problem = ''; } catch (e) { problem = e.message; }
    drawNow();
  };
  const start = el('button', { type: 'button', id: 'compressPending', onclick: async () => {
    start.disabled = true;
    try { const t = await runTool({ act: 'pending' }, (x) => { say.textContent = x.total ? `${num(x.done)} of ${num(x.total)} parts…` : `Started ${span(Date.now() - x.at)} ago…`; }); say.textContent = `Done: ${size(t.result.freed)} freed.`; } catch (e) { say.textContent = `It failed: ${e.message}`; }
    start.disabled = false;
    read();
  } }, 'Compress what waits now');

  const drawPast = () => {
    const runs = runsOf(app.d).filter((r) => r.compression).map((r) => ({ r, f: runFacts(r, app) })).filter((x) => x.f.compression.kind !== 'none').reverse();
    const done = app.d.stats.flatMap((s) => s.compress.map((c) => Object.assign({ vod: s.vod }, c))).filter((c) => c.changed || c.failed).sort((a, b) => b.t - a.t);
    const stalls = app.d.stats.flatMap((s) => (s.stalls || []).map((x) => Object.assign({ vod: s.vod }, x))).sort((a, b) => b.t - a.t);
    const restarts = app.d.stats.flatMap((s) => (s.restarts || []).map((x) => Object.assign({ vod: s.vod }, x))).sort((a, b) => b.t - a.t), times = (k) => restarts.filter((x) => x.kind === k).length;
    const of = (k) => runs.filter((x) => x.f.compression.kind === k).length;
    const parts = done.reduce((n, c) => n + (c.changed || 0), 0), ms = done.reduce((n, c) => n + (c.changed ? c.ms : 0), 0);
    const name = (x) => (app.vodByKey.get(x.vod) || {}).channel || x.vod;
    fill(past,
      el('section', { class: 'cards' }, card('After runs', `${num(of('done'))} of ${num(runs.length)} finished`, ['timeout', 'failed', 'closed', 'silent'].filter(of).map((k) => `${num(of(k))} ${COMPRESS[k].toLowerCase()}`).join(', '), of('timeout') || of('failed') ? 'bad' : ''),
        card('Compressed', plural(parts, 'part'), `${plural(done.length, 'time')}, ${size(done.reduce((n, c) => n + (c.freed || 0), 0))} freed`), card('Per part', parts ? span(ms / parts) : '–', 'with its neighbours read and written'),
        card('Encoder restarts', num(times('restart')), restarts.length ? `${plural(times('failed'), 'part')} left lossless, given up ${plural(times('gaveUp'), 'time')}` : 'none recorded', times('gaveUp') || times('failed') ? 'bad' : times('restart') ? 'warn' : '')),
      stalls.length ? [el('h2', null, 'Where it stood still'), table([['When', (x) => when(x.t)], ['VOD', name], ['Part', (x) => (x.num == null ? '' : x.num), 'num'], ['Step', (x) => x.step], ['For at least', (x) => span(x.ms), 'num']], stalls, { onrow: (x) => app.go('trace', { vod: x.vod, stages: ['compress'] }) })] : '',
      restarts.length ? [el('h2', null, 'Encoder restarts'), el('p', { class: 'muted' }, 'The encoder is started again when it says nothing for 30 s, or crashes, and its part is encoded once more.'),
        table([['When', (x) => when(x.t)], ['What', (x) => badge(x.kind === 'restart' && x.again ? 'Started again, 2nd time' : TROUBLE[x.kind][0], TROUBLE[x.kind][1])], ['VOD', (x) => (x.vod ? name(x) : 'a measurement')], ['Part', (x) => (x.num == null ? '' : x.num), 'num'], ['Why', (x) => x.why + (x.left ? `, ${plural(x.left, 'part')} left to do` : '')],
          ['Had run for', (x) => (x.ranMs == null ? '' : long(x.ranMs)), 'num'], ['Parts it had done', (x) => (x.parts == null ? '' : num(x.parts)), 'num'], ['Frames unanswered', (x) => (x.unanswered == null ? '' : num(x.unanswered)), 'num'], ['Its tab', (x) => (x.hidden === undefined ? '' : x.hidden ? 'In the background' : 'In front')]],
        restarts, { onrow: (x) => app.go('trace', { vod: x.vod, stages: ['compress'] }), can: (x) => !!x.vod })] : '',
      el('h2', null, 'After each run'),
      runs.length ? table([['Run', (x) => when(x.r.at)], ['Parts saved', (x) => num(x.f.parts), 'num'], ['Ended', (x) => [compressBadge(x.f.compression), x.f.compression.more ? el('span', { class: 'muted' }, ' another run went on') : '']], ['Took', (x) => long(x.f.compression.ms), 'num'], ['VODs recorded', (x) => num(x.r.phases.filter((p) => p.after).length), 'num'], ['Freed', (x) => (x.f.compression.freed ? size(x.f.compression.freed) : ''), 'num'], ['Why', (x) => x.f.compression.error || (x.f.compression.inferred ? 'worked out from its length' : '')]], runs, { onrow: (x) => app.openRun(runKey(x.r)) }) : muted('No run saved anything yet.'),
      el('h2', null, 'Each VOD'),
      done.length ? table([['When', (c) => when(c.t)], ['VOD', name], ['Compressed', (c) => num(c.changed), 'num'], ['Already small', (c) => num(c.already), 'num'], ['Left as they were', (c) => num(c.kept), 'num'], ['Failed', (c) => (c.failed ? badge(num(c.failed), 'bad') : ''), 'num'], ['Freed', (c) => size(c.freed), 'num'], ['Took', (c) => span(c.ms), 'num'], ['Per part', (c) => (c.changed ? span(c.ms / c.changed) : ''), 'num'], ['Encoder', (c) => (c.encoder ? `${c.encoder}, ${c.encoders} at once` : '')], ['Stretches', (c) => num(c.stretches), 'num']], done.slice(0, 200), { onrow: (c) => app.openVod(c.vod) }) : muted('Nothing compressed yet.'));
  };
  drawNow();
  drawPast();
  if (d.live) read();
  return { el: el('div', { id: 'compression' }, now, past), refresh: () => { drawNow(); drawPast(); }, tick: drawNow, live: true };
}
