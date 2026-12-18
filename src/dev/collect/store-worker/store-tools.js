// Storage worker, dev version only: the release build replaces it with an
// empty one (build.mjs), so nothing may import a name from here. Adds the
// dev log (dev/collect/store-worker/dev-db.js) and the Dev page's tools to what the page can ask.
import { scope } from '../../../common/global-scope.js';
import { CHANNEL } from '../../../common/messages.js';
import { storeApi } from '../../../store-worker/store-requests.js';
import { WITH_PROGRESS } from '../../../common/storage-requests.js';
import * as devDb from './dev-db.js';
import { audioRange, idb } from '../../../store-worker/database.js';
import { invalidateSavedTotal, listSaved, loadRecord, loadSavedNums, savedChanged } from '../../../store-worker/saved-db.js';
import { compressAt, framesOf } from '../../../store-worker/compress-db.js';
import { adtsInfo, splitAdts } from '../../../media/adts-muxer.js';
import { decodeFrames, encoderDelay, encoderName, reencode } from '../../../store-worker/aac/aac-encode.js';
import { partEntry } from '../../../common/saved-format.js';
import { alertsIn } from '../../analysis/aggregate.js';
import { crashOf } from '../../analysis/crash.js';
import { addSleep, sleepBetween, TICK_MS } from '../../analysis/sleep.js';
import { limits, watchers } from '../../../store-worker/aac/codec-watchdog.js';
import { stallsIn } from '../../analysis/stall.js';
import { span } from '../../analysis/findings/words.js';
import { startStoreWatch, storeNow, takeTimes, watchCalls, watchStuck } from './store-watch.js';
import { compareSound, holeAt, peaks, rms, toPcm16 } from '../../analysis/sound.js';

scope.__vuDevMark = 'vod-unmuter dev tools';

let setup = { on: false, faults: null };
const faults = () => (setup.on && setup.faults && setup.faults.until > Date.now() ? setup.faults : null);

// Serious problems, told to the page (page-tools.js), which passes them on
// to the extension's icon.
let channel = null;
try { channel = new BroadcastChannel(CHANNEL); if (channel.unref) channel.unref(); } catch (e) { /* none */ }
const alert = (alerts) => { if (alerts.length && channel) channel.postMessage({ type: 'dev-alert', alerts }); };

const compressState = () => [...compressAt].map(([lane, x]) => ({ lane: String(lane), vod: x.vod, num: x.num, step: x.step, ms: Date.now() - x.at }));
if (channel) channel.addEventListener('message', ({ data: m }) => {
  if (!m || m.type !== 'dev-status?' || !setup.on) return;
  const now = storeNow();
  if (compressAt.size || now.calls.length || now.locks.length) channel.postMessage(Object.assign({ type: 'dev-steps', id: m.id, tab: setup.tab, steps: compressState() }, now));
});

let cost = { ms: 0, lines: 0, writes: 0, since: Date.now() };
async function devLogAdd(lines) {
  const t0 = performance.now(), n = await devDb.devLogAdd(lines);
  // What the log itself costs: noted every 3000 lines.
  cost.ms += performance.now() - t0;
  cost.lines += n;
  cost.writes++;
  if (cost.lines >= 3000) { const c = cost; cost = { ms: 0, lines: 0, writes: 0, since: Date.now() }; addOwn({ level: 'trace', stage: 'tool', text: `the dev log: ${c.lines} lines written in ${Math.round(c.ms)} ms, ${c.writes} writes`, data: { devCost: { lines: c.lines, ms: Math.round(c.ms), writes: c.writes, since: c.since } } }); }
  alert(alertsIn(lines, sleepsNow()));
  return n;
}

// A line of this worker's own (store-watch.js).
const addOwn = (l) => devLogAdd([Object.assign({ t: Date.now(), where: 'storage', tab: setup.tab, ver: setup.version }, l)]).catch(() => {});
startStoreWatch({ on: () => setup.on, add: addOwn });

// This worker runs only the extension's code: every uncaught error is ours.
function note(error, ev) {
  const c = setup.on && crashOf(error, ev);
  if (c) devLogAdd([{ t: Date.now(), where: 'storage', tab: setup.tab, ver: setup.version, level: 'error', stage: 'crash', text: `crash: ${c.message}`, data: c }]).catch(() => {});
}
if (scope.addEventListener) {
  scope.addEventListener('error', (ev) => note(ev.error, ev));
  scope.addEventListener('unhandledrejection', (ev) => note(ev.reason, null));
}

// ---- compression that stays at the same place
const told = new WeakMap(); // a place (compressAt's entry) -> how many times it was said
function watchStalls(slept) {
  if (slept) for (const x of compressAt.values()) x.at += slept; // (asleep isn't stuck)
  for (const s of stallsIn(compressAt, told, Date.now())) {
    if (!setup.on) continue;
    const line = { t: Date.now(), where: 'storage', tab: setup.tab, ver: setup.version, level: 'trace', stage: 'compress', vod: s.vod, text: `compression stalled: ${s.num === null ? '' : `part ${s.num}, `}${s.step} for ${span(s.ms)}`, data: { stalled: true, stalledMs: s.ms, step: s.step, num: s.num, lane: s.lane, waiting: s.waiting, others: [...compressAt].map(([lane, x]) => ({ lane, vod: x.vod, num: x.num, step: x.step, ms: Date.now() - x.at })) } };
    if (typeof s.num === 'number') line.seg = s.num;
    if (s.fault) line.fault = 1;
    devLogAdd([line]).catch(() => {});
  }
}
// The encoder stopped answering, or crashed, and was started again; a part
// failed for it; compressing given up. The encoder doesn't know its part:
// the one longest at this step (the others take far less than a second).
const blamed = new WeakSet();
watchers.trouble = (x) => {
  if (!setup.on) return;
  let { vod, num } = x;
  if (!vod) {
    const at = [...compressAt.values()].filter((p) => /encoder|encoding/.test(p.step)).sort((a, b) => blamed.has(a) - blamed.has(b) || a.at - b.at)[0];
    if (at) { blamed.add(at); ({ vod, num } = at); }
  }
  const line = { t: Date.now(), where: 'storage', tab: setup.tab, ver: setup.version, level: 'trace', stage: 'compress', text: '', data: Object.assign({}, x, { trouble: x.kind, vod, num, hidden: setup.hidden, silentFor: x.silent ? limits.lookMs * limits.looks : undefined }) };
  delete line.data.kind;
  line.text = x.kind === 'restart' ? `encoder started again${x.again ? ' (second time for this part)' : ''}: ${x.why}${x.ranMs >= 0 ? `, after ${span(x.ranMs)} and ${x.parts} part(s)` : ''}` : x.kind === 'failed' ? `part ${num} left lossless: ${x.why}${x.input ? ` (its sound: ${x.input.bad} unusable sample(s), ${x.input.clamped} out of range, peak ${x.input.peak})` : ''}` : `compressing given up until the next run: ${x.why}`;
  if (vod) line.vod = vod;
  if (typeof num === 'number') line.seg = num;
  devLogAdd([line]).catch(() => {});
};
// "Compression stops answering" (failure switch): until it's off.
async function heldUp(vod) {
  if (!faults() || !faults().hang) return;
  const key = `made up ${Math.random()}`;
  compressAt.set(key, { vod, num: null, step: 'stopped by a failure switch', at: Date.now(), fault: true });
  while (faults() && faults().hang) await new Promise((r) => setTimeout(r, 1000));
  compressAt.delete(key);
}

// ---- sleep
const look = () => ({ wall: Date.now(), mono: performance.now() });
let lastLook = null, slept = []; // the last sleeps seen here
// With the one that just ended, when a line comes before the next look.
function sleepsNow() {
  const s = lastLook && sleepBetween(lastLook, look(), setup.own);
  return s ? addSleep(slept, s) : slept;
}
function watchSleep() {
  if (lastLook) return;
  lastLook = look();
  const timer = setInterval(() => {
    const now = look(), s = sleepBetween(lastLook, now, setup.own);
    lastLook = now;
    if (s) slept = addSleep(slept, s).slice(-20);
    watchStalls(s ? s.to - s.from : 0);
    watchStuck(s ? s.to - s.from : 0);
    if (s && setup.on) devLogAdd([{ t: s.to, where: 'storage', tab: setup.tab, ver: setup.version, level: 'trace', stage: 'sleep', text: `the computer was asleep for ${span(s.to - s.from)}`, data: s }]).catch(() => {});
  }, TICK_MS);
  if (timer.unref) timer.unref(); // (tests)
}

// ---- sound
const mono = (chans) => {
  if (chans.length === 1) return chans[0];
  const out = new Float32Array(chans[0].length);
  for (const c of chans) for (let i = 0; i < out.length; i++) out[i] += c[i] / chans.length;
  return out;
};
const sameKind = (a, b) => !!a && !!b && adtsInfo(a).sampleRate === adtsInfo(b).sampleRate && adtsInfo(a).channels === adtsInfo(b).channels;
const LEAD = 8; // frames decoded before a part, so it starts as it does in the player

// A part's frames, with the end of what plays before it.
async function partFrames(vod, num) {
  const rec = await loadRecord(vod, num);
  const frames = await framesOf(rec);
  if (!frames.length) return null;
  const prev = await framesOf(await loadRecord(vod, num - 1));
  const lead = (prev.length ? prev : rec.lead ? splitAdts(rec.lead) : []).slice(-LEAD);
  return { rec, frames, lead: sameKind(lead[0], frames[0]) ? lead : [], info: adtsInfo(frames[0]) };
}

// One saved part as samples to play and draw; `join`: the 3 seconds on each
// side of where it meets the next part, decoded in one go like the player.
async function devPart(vod, num, join) {
  const p = await partFrames(vod, num);
  if (!p) return { error: 'this part isn\'t saved, or can\'t be read' };
  let frames = p.lead.concat(p.frames), from = p.lead.length * 1024, to = frames.length * 1024, at = null;
  if (join) {
    const next = await framesOf(await loadRecord(vod, num + 1));
    if (!sameKind(next[0], p.frames[0])) return { error: 'the next part isn\'t saved' };
    const side = Math.ceil((3 * p.info.sampleRate) / 1024);
    const left = p.frames.slice(-(side + LEAD));
    frames = left.concat(next.slice(0, side));
    from = Math.min(LEAD, left.length) * 1024;
    to = frames.length * 1024;
    at = left.length * 1024 - from;
  }
  const chans = await decodeFrames(frames, p.info);
  to = Math.min(to, chans[0].length);
  const m = mono(chans).subarray(from, to);
  return {
    num, join: !!join, rate: p.info.sampleRate, channels: p.info.channels, seconds: (to - from) / p.info.sampleRate, joinAt: at === null ? null : at / p.info.sampleRate,
    hole: at === null ? null : holeAt(m, at + 512, p.info.sampleRate), fmt: p.rec.fmt, kbps: p.rec.kbps || null, bytes: partEntry(p.rec).bytes, peaks: peaks(m), loudness: rms(m), pcm: toPcm16(chans, from, to),
  };
}

// Every saved part of a VOD: can it be decoded, is it silent, does it follow
// the one before in time, and is there a hole where they meet? Music and
// speech have holes of their own, so the same question is asked in the
// middle of the parts (`elsewhere`): only a difference means something.
const newCheck = (vod, parts) => ({ vod, parts, unreadable: [], silent: [], gaps: [], holes: [], joins: 0, joinKinds: {}, elsewhere: { tested: 0, holes: 0 }, formats: {} });
// One part, added to `out`; `prev`: what this gave for the part before it.
async function checkPart(out, vod, num, prev) {
  const rec = await loadRecord(vod, num);
  const frames = await framesOf(rec);
  const kind = rec ? rec.fmt + (rec.kbps ? ` ${rec.kbps} kbps` : '') : '';
  if (rec) out.formats[kind] = (out.formats[kind] || 0) + 1;
  if (!frames.length) { out.unreadable.push(num); return null; }
  const info = adtsInfo(frames[0]);
  const follows = prev && prev.num === num - 1 && sameKind(prev.frames[0], frames[0]);
  const lead = follows ? prev.frames.slice(-40) : [];
  try {
    const x = mono(await decodeFrames(lead.concat(frames), info));
    const start = lead.length * 1024;
    if (x.length < start + (frames.length - 3) * 1024) out.unreadable.push(num);
    if (rms(x, start) < 1e-4) out.silent.push(num);
    for (const at of [0.3, 0.45, 0.6, 0.75]) {
      const p = start + Math.round((x.length - start) * at);
      out.elsewhere.tested++;
      if (holeAt(x, p, info.sampleRate)) out.elsewhere.holes++;
    }
    if (follows) {
      out.joins++;
      const gapMs = (rec.pts - prev.pts) / 90 - (prev.frames.length * 1024 * 1000) / info.sampleRate;
      if (rec.pts >= 0 && prev.pts >= 0 && Math.abs(gapMs) > 45) out.gaps.push({ num, ms: Math.round(gapMs) });
      const pair = out.joinKinds[`${prev.kind} → ${kind}`] || (out.joinKinds[`${prev.kind} → ${kind}`] = { joins: 0, holes: 0 });
      pair.joins++;
      if (holeAt(x, start + 512, info.sampleRate)) { out.holes.push(num); pair.holes++; }
    }
  } catch (e) { out.unreadable.push(num); }
  return { num, frames, kind, pts: rec.pts };
}
async function devSoundCheck(vod, onProgress) {
  const nums = [...await loadSavedNums(vod)].sort((a, b) => a - b);
  const t0 = Date.now(), out = newCheck(vod, nums.length);
  let prev = null;
  for (const [i, num] of nums.entries()) {
    prev = await checkPart(out, vod, num, prev);
    if (onProgress) onProgress(i + 1, nums.length);
  }
  out.ms = Date.now() - t0;
  return out;
}

// After each VOD's compression: a few of its parts, picked at random, with
// the part before them so the join is heard too.
const SAMPLE = 4;
async function sampleSound(vod) {
  const nums = [...await loadSavedNums(vod)], has = new Set(nums), t0 = Date.now();
  const picked = [];
  for (const left = nums.slice(); left.length && picked.length < SAMPLE;) picked.push(left.splice(Math.floor(Math.random() * left.length), 1)[0]);
  if (!picked.length) return;
  const out = newCheck(vod, picked.length);
  for (const num of picked) {
    const aside = newCheck(vod, 0); // (the part before isn't one of those tested)
    await checkPart(out, vod, num, has.has(num - 1) ? await checkPart(aside, vod, num - 1, null) : null);
  }
  const bad = out.unreadable.length + out.silent.length + out.gaps.length;
  out.ms = Date.now() - t0;
  addOwn({ level: 'trace', stage: 'sound', vod, text: `${picked.length} saved part(s) tested at random: ${bad ? `${out.unreadable.length} unreadable, ${out.silent.length} silent, ${out.gaps.length} not following the part before` : 'all play'}${out.holes.length ? `, ${out.holes.length} of ${out.joins} joins with a short silence` : ''}`, data: Object.assign(out, { sample: picked, bad }) });
}

// A saved part next to the original Twitch still has (`adts`: its frames).
async function devCompareSound(vod, num, adts) {
  const p = await partFrames(vod, num);
  const other = splitAdts(adts || new Uint8Array(0));
  if (!p || !other.length) return { error: 'nothing to compare' };
  if (!sameKind(other[0], p.frames[0])) return { error: 'another sample rate or number of channels' };
  const a = mono(await decodeFrames(p.lead.concat(p.frames), p.info)).subarray(p.lead.length * 1024);
  const b = mono(await decodeFrames(other, p.info));
  return Object.assign({ num, rate: p.info.sampleRate, frames: [p.frames.length, other.length], peaks: [peaks(a), peaks(b)] }, compareSound(a, b) || { error: 'too short to compare' });
}

// ---- benchmark
// The same 60 parts of made-up sound, compressed one at a time then two at
// once. No saved sound is read or written.
const BENCH_PARTS = 60, BENCH_SECONDS = 10;
async function devBenchmark(kbps = 96, parts = BENCH_PARTS, onProgress) {
  const info = { sampleRate: 48000, channels: 2 };
  const encoder = await encoderName(kbps);
  const out = { kbps, parts, secondsPerPart: BENCH_SECONDS, encoder, cores: (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || null, runs: [] };
  const delay = encoder === 'none' ? null : await encoderDelay(info, kbps); // (starts the encoder too)
  if (delay === null) return Object.assign(out, { error: 'this browser has no AAC encoder here' });
  const n = 1024 * Math.round((BENCH_SECONDS * info.sampleRate) / 1024);
  let seed = 7;
  const signal = Array.from({ length: 2 }, (_, c) => {
    const x = new Float32Array(n);
    let y = 0;
    for (let i = 0; i < n; i++) { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; y = 0.95 * y + 0.06 * (seed / 4294967296 - 0.5); x[i] = y + 0.2 * Math.sin((i * (220 + 110 * c) * 2 * Math.PI) / 48000) * (0.6 + 0.4 * Math.sin(i / 9000)); }
    return x;
  });
  const source = splitAdts(await reencode(null, signal, info, kbps, delay, n / 1024) || new Uint8Array(0));
  let done = 0;
  for (const lanes of [1, 2]) {
    let left = parts;
    const t0 = performance.now();
    let decodeMs = 0;
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (left-- > 0) {
        const t = performance.now();
        const pcm = await decodeFrames(source, info);
        decodeMs += performance.now() - t;
        await reencode(null, pcm, info, kbps, delay, source.length);
        if (onProgress) onProgress(++done, parts * 2);
      }
    }));
    const ms = performance.now() - t0;
    out.runs.push({ encoders: lanes, ms: Math.round(ms), msPerPart: Math.round((ms / parts) * 10) / 10, decodeMsPerPart: Math.round((decodeMs / parts) * 10) / 10 });
  }
  out.speedup = Math.round((out.runs[0].ms / out.runs[1].ms) * 100) / 100;
  // Storage: 40 records the size of a lossless part, written then read.
  const ids = Array.from({ length: 40 }, (_, i) => `#bench-${i}`);
  let t = performance.now();
  for (const id of ids) await devDb.devToolPut({ id, at: 0, data: new Uint8Array(2e5) });
  out.writeMsPerPart = Math.round(((performance.now() - t) / ids.length) * 10) / 10;
  t = performance.now();
  for (const id of ids) await devDb.devToolGet(id);
  out.readMsPerPart = Math.round(((performance.now() - t) / ids.length) * 10) / 10;
  await devDb.devToolDelete(ids);
  return out;
}

// ---- storage
// Sizes, and whether the saved sound is whole. Only looks.
async function devHealth(deep, onProgress) {
  const out = { at: Date.now(), problems: [] };
  try { const e = await navigator.storage.estimate(); Object.assign(out, { usage: e.usage, quota: e.quota }); } catch (e) { /* not given */ }
  try { out.persisted = await navigator.storage.persisted(); } catch (e) { /* not given */ }
  const got = await idb(['audio', 'parts', 'vods', 'gone'], 'readonly', (audio, parts, vods, gone, res) => {
    const r = { audio: audio.getAllKeys(), partKeys: parts.getAllKeys(), parts: parts.getAll(), vods: vods.getAll(), gone: gone.getAll() };
    r.gone.onsuccess = () => { res.value = Object.fromEntries(Object.entries(r).map(([k, q]) => [k, q.result])); };
  });
  if (!got) return Object.assign(out, { problems: ['the saved-audio database can\'t be opened'] });
  const audio = new Set(got.audio), parts = new Set(got.partKeys);
  const vodOf = (k) => String(k).slice(0, String(k).lastIndexOf('|'));
  const known = new Set(got.vods.map((v) => v.vod));
  const formats = {};
  got.parts.forEach((p) => { const k = p.fmt ? p.fmt + (p.kbps ? ` ${p.kbps} kbps` : '') : 'saved before 2.2.0'; const f = formats[k] || (formats[k] = { parts: 0, bytes: 0 }); f.parts++; f.bytes += p.bytes || 0; });
  const goneFiles = got.gone.reduce((n, g) => n + Object.values(g.files || {}).reduce((a, b) => a + b.length, 0), 0);
  const sum = (o) => JSON.stringify(o).length;
  Object.assign(out, {
    audio: { parts: audio.size, bytes: got.parts.reduce((n, p) => n + (p.bytes || 0), 0), vods: new Set(got.audio.map(vodOf)).size, formats },
    records: { vods: got.vods.length, bytes: sum(got.vods) }, gone: { vods: got.gone.length, files: goneFiles, bytes: sum(got.gone) }, devLog: await devDb.devLogSize(),
    waiting: got.vods.filter((v) => v.toCompress).map((v) => v.vod), empty: got.vods.filter((v) => ![...parts].some((k) => vodOf(k) === v.vod)).length,
  });
  const say = (kind, list) => { if (list.length) out.problems.push({ kind, count: list.length, examples: list.slice(0, 20) }); };
  say('sound without its size entry', [...audio].filter((k) => !parts.has(k)));
  say('a size entry without sound', [...parts].filter((k) => !audio.has(k)));
  say('parts without their VOD\'s record', [...new Set(got.audio.map(vodOf))].filter((v) => !known.has(v)));
  if (deep) {
    const bad = [], wrongSize = [], keys = got.audio;
    const size = new Map(got.partKeys.map((k, i) => [k, got.parts[i].bytes]));
    for (let i = 0; i < keys.length; i++) {
      const at = String(keys[i]).lastIndexOf('|');
      const rec = await loadRecord(String(keys[i]).slice(0, at), Number(String(keys[i]).slice(at + 1)));
      let ok = !!rec && !!rec.data;
      if (ok && rec.fmt !== 'deflate') { try { ok = (await framesOf(rec)).length > 0; } catch (e) { ok = false; } }
      if (!ok) bad.push(keys[i]);
      else if (size.has(keys[i]) && size.get(keys[i]) !== rec.data.byteLength) wrongSize.push(keys[i]);
      if (onProgress && (i % 20 === 19 || i === keys.length - 1)) onProgress(i + 1, keys.length);
    }
    out.read = keys.length;
    // Saving and compressing go on meanwhile: what looks wrong is looked at
    // again, the sound and its entry read at the same moment.
    const still = async (list, wrong) => {
      const left = [];
      for (const k of list) {
        const now = await idb(['audio', 'parts'], 'readonly', (audio, parts, res) => { const a = audio.get(k), p = parts.get(k); p.onsuccess = () => { res.value = { a: a.result, p: p.result }; }; });
        if (now && now.a && wrong(now)) left.push(k);
      }
      return left;
    };
    say('parts that can\'t be read', await still(bad, () => true));
    say('parts whose size entry is wrong', await still(wrongSize, ({ a, p }) => !p || p.bytes !== a.data.byteLength));
  }
  return out;
}

// How each part of a VOD is stored: [{ num, bytes, fmt, kbps }].
const devParts = (vod) => idb('parts', 'readonly', (parts, out) => {
  const k = parts.getAllKeys(audioRange(vod)), v = parts.getAll(audioRange(vod));
  v.onsuccess = () => { out.value = k.result.map((key, i) => Object.assign({ num: Number(String(key).split('|')[1]) }, v.result[i])).sort((a, b) => a.num - b.num); };
});

async function devClearAll() {
  invalidateSavedTotal();
  const ok = await idb(['audio', 'parts', 'vods', 'gone'], 'readwrite', (audio, parts, vods, gone, out) => {
    audio.clear();
    parts.clear();
    vods.clear();
    gone.clear();
    out.value = true;
  });
  if (!ok) return null;
  invalidateSavedTotal();
  savedChanged();
  cost = { ms: 0, lines: 0, writes: 0, since: Date.now() };
  takeTimes();
  await devDb.devLogClear();
  return true;
}

// ---- what the page can ask
const { saveRecord, putRecord, noteVodCheck, compressVod, compressVods } = storeApi;
// The time each part took, noted when its VOD is done; then its sound is tested.
async function timed(run) {
  const startedAt = Date.now();
  try { return await run(); } finally {
    for (const [vod, parts] of takeTimes()) {
      if (!setup.on) continue;
      addOwn({ level: 'trace', stage: 'compress', vod, text: `time per part: ${parts.length} part(s), ${Math.round(parts.reduce((n, p) => n + p[1], 0) / parts.length)} ms each`, data: { partTimes: parts.slice(0, 3000), startedAt } });
      sampleSound(vod).catch(() => {});
    }
  }
}
Object.assign(storeApi, {
  devLogAdd, devLogRead: devDb.devLogRead, devLogQuery: devDb.devLogQuery, devLogClear: devDb.devLogClear, devClearAll, devRequestCounts: devDb.devRequestCounts,
  devStats: devDb.devStats, devToolPut: devDb.devToolPut, devToolGet: devDb.devToolGet, devToolList: devDb.devToolList, devAnswers: devDb.devAnswers, devHistory: devDb.devHistory,
  devCompressState: compressState,
  compressVod: async (...a) => { await heldUp(a[0]); return timed(() => compressVod(...a)); },
  compressVods: (...a) => timed(() => compressVods(...a)),
  devHidden: (hidden) => { setup.hidden = !!hidden; return true; },
  devSetup: (s) => { setup = Object.assign({ on: false, faults: null }, s); if (setup.on) watchSleep(); return true; },
  devPart, devParts, devSoundCheck, devCompareSound, devBenchmark, devHealth,
  // "Browser storage full" (failure switch).
  saveRecord: (...a) => (faults() && faults().full ? Promise.resolve({ record: { quotaExceeded: true } }) : saveRecord(...a)),
  putRecord: (...a) => (faults() && faults().full ? Promise.resolve({ quotaExceeded: true }) : putRecord(...a)),
  // Sound lost since the previous check: an alert.
  noteVodCheck: async (vod, check) => {
    const ok = await noteVodCheck(vod, check);
    if (ok === true && setup.on && !faults()) {
      const v = (await listSaved(true)).find((x) => x.vod === vod);
      const last = v && v.dev && v.dev.checks[v.dev.checks.length - 1];
      if (last && last.lost) alert([{ key: `lost ${vod} ${last.at}`, at: last.at, kind: 'lost', text: `${last.lost} part(s) deleted before they could be saved`, vod }]);
    }
    return ok;
  },
});
for (const fn of ['devSoundCheck', 'devBenchmark', 'devHealth']) WITH_PROGRESS.add(fn);
watchCalls();
