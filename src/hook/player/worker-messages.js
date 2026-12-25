// What the hook instances, the UI and the other tabs tell each other over the
// BroadcastChannel (common/messages.js, section 4).

import {
  channel,
  devSink,
  IS_PAGE,
  mp4Dirs,
  ORIGIN,
  post,
  renditions,
  RESTRICTED,
  saveMode,
  settings,
  TAB,
  updateSettings,
  vodIdsByBase,
  WHERE,
} from '../base/hook-state.js';
import { log, logLines } from '../base/hook-log.js';
import { aacSupported } from '../base/aac-support.js';
import { callStore, storeStatus } from '../saved-audio/store-client.js';
import {
  deleteSavedVod,
  expireSaved,
  invalidateSavedTotal,
  loadSavedNums,
  storageFull,
  updateVodInfo,
} from '../saved-audio/saved-parts.js';
import { setResult } from '../recovery/sound-sources.js';
import { currentJob, isCurrent, jobs } from '../recovery/recovery-state.js';
import { countReasons, scheduleResult, sendResult, sendState } from '../recovery/ui-updates.js';
import { noteVodTotals, recheckSaved } from '../recovery/check-order.js';
import { dropBehind, maybeSaveAll } from '../recovery/save-parts.js';
import { compressJob } from '../recovery/compress-requests.js';
import { AHEAD_MIN_PLAY } from '../recovery/player-position.js';
import { jobName } from '../base/log-names.js';

/** The first 'settings' message has arrived. */
let settingsLoaded = false;

/** hello: an instance or the UI starts; the current job tells it where it is. */
function onHello(m) {
  const active = jobs.filter((j) => isCurrent(j)).pop();
  if (active && (!m.vodId || !active.vodId || String(active.vodId) === String(m.vodId))) sendState(active);
}

/** master: another instance read a VOD's master playlist: its qualities, VOD id and MP4 qualities. */
function onMaster(m) {
  if (Array.isArray(m.dirs) && !renditions.has(m.vodBase)) renditions.set(m.vodBase, m.dirs);
  if (m.vodId && !vodIdsByBase.has(m.vodBase)) {
    vodIdsByBase.set(m.vodBase, m.vodId);
    for (const j of jobs) if (j.vodBase === m.vodBase && !j.vodId) j.vodId = m.vodId;
  }
  if (Array.isArray(m.mp4) && m.mp4.length) {
    if (!mp4Dirs.has(m.vodBase)) mp4Dirs.set(m.vodBase, new Set());
    for (const d of m.mp4) mp4Dirs.get(m.vodBase).add(d);
  }
}

/**
 * settings: the first one loads the saved settings over the defaults: that is
 * no change by the user, so it is logged as what was loaded. It also sends the
 * dev log's lines held until now (dev/collect/hook/dev-log.js).
 */
function onSettings(m) {
  const before = updateSettings(m.settings);
  if (devSink.flush) devSink.flush();
  const changed = Object.keys(settings).filter(
    (k) => k in before && JSON.stringify(settings[k]) !== JSON.stringify(before[k]),
  );
  const show = JSON.stringify;
  if (changed.length) {
    log(
      'debug',
      settingsLoaded
        ? `settings changed: ${changed.map((k) => `${k} ${show(before[k])} → ${show(settings[k])}`).join(', ')}`
        : `settings loaded: ${changed.map((k) => `${k} ${show(settings[k])} (default ${show(before[k])})`).join(', ')}`,
    );
  }
  settingsLoaded = true;
  if (IS_PAGE) expireSaved(Number(settings.keepDays) || 0, settings.channelRules).catch(() => {});
  for (const job of jobs) {
    if (settings.saveAudio && !before.saveAudio) job.savedAll = false;
    if (Number(settings.maxStorageMB) !== Number(before.maxStorageMB)) {
      job.limitReached = false;
      job.savedAll = false;
    }
    if (job.finished && isCurrent(job)) {
      sendResult(job);
      maybeSaveAll(job);
      if (settings.saveQuality !== before.saveQuality) compressJob(job);
    }
  }
}

/**
 * deleteSaved: every instance forgets that VOD's saved sound (and doesn't
 * save it again right away this session); the page instance deletes it from
 * disk. Parts unmuted from the saved copy are checked again: Twitch may still
 * have them.
 */
async function onDeleteSaved(m) {
  invalidateSavedTotal();
  for (const job of jobs) {
    if (job.vodKey !== m.vodKey) continue;
    job.noSave = true;
    job.forceSave = false;
    job.pinned = false;
    job.saved.clear();
    job.savedBytes = 0;
    job.savedAt = null;
  }
  if (IS_PAGE) {
    log('info', `deleting the saved sound of VOD ${m.vodKey} (asked from the menu)`);
    try {
      await deleteSavedVod(m.vodKey);
    } catch (e) {
      log('warn', `could not delete the saved sound of VOD ${m.vodKey}`, e);
    }
  }
  for (const job of jobs) if (job.vodKey === m.vodKey) recheckSaved(job, job.segs);
  for (const job of jobs) if (job.vodKey === m.vodKey && job.finished) sendResult(job);
}

/**
 * position: where the player is (sent every second, even paused). The first
 * position known, or a rewind: parts ahead may need saving.
 */
function onPosition(m) {
  const job = currentJob;
  if (!job || job.auto) return;
  let metaChanged = false;
  if (typeof m.vodId === 'string' && m.vodId && job.vodId !== m.vodId) {
    job.vodId = m.vodId;
    metaChanged = true;
  }
  if (typeof m.title === 'string' && m.title && job.title !== m.title) {
    job.title = m.title;
    metaChanged = true;
  }
  if (metaChanged) {
    for (const j of jobs)
      if (j.vodKey === job.vodKey) {
        if (job.vodId) j.vodId = job.vodId;
        if (job.title) j.title = job.title;
      }
    if (job.saved.size) noteVodTotals(job);
  }
  const prev = job.position;
  job.position = m.t;
  clearTimeout(job.positionTimer);
  if (saveMode() === 'unplayed' && (prev === undefined || m.t < prev - 15)) {
    job.savedAll = false;
    maybeSaveAll(job);
  }
}

/**
 * played: the player went from m.from to m.to (seconds of the VOD). A part
 * watched (almost) entirely counts as played. "Ahead of me": after 20 s of
 * continuous playback, everything before the position (minus those 20 s) is
 * behind you, watched or skipped.
 */
async function onPlayed(m) {
  const job = currentJob;
  if (!job || job.auto) return;
  const done = [];
  for (const s of job.segs) {
    const overlap = Math.min(m.to, s.start + s.duration) - Math.max(m.from, s.start);
    if (overlap <= 0 || s.played) continue;
    s.playedSeconds = (s.playedSeconds || 0) + overlap;
    if (s.playedSeconds < s.duration - 1) continue;
    s.played = true;
    done.push(s);
  }
  const run =
    job.playStretch && Math.abs(m.from - job.playStretch.end) <= 1.5
      ? job.playStretch
      : (job.playStretch = { start: m.from, end: m.from });
  run.end = m.to;
  if (run.end - run.start >= AHEAD_MIN_PLAY) {
    const pos = run.end - AHEAD_MIN_PLAY;
    if (pos > (job.behind || 0)) {
      job.behind = pos;
      updateVodInfo(job.vodKey, { behind: pos });
    }
  }
  if (saveMode() === 'unplayed') await dropBehind(job, done);
}

/** diag-request: the diagnostic report (ui.js) asks for this instance's log and self-check. */
async function onDiagRequest(m) {
  let idbOk = null;
  try {
    idbOk = !!(await callStore('available'));
  } catch (e) {
    idbOk = false;
  }
  post({
    type: 'diag-reply',
    id: m.id,
    where: WHERE,
    origin: ORIGIN,
    logs: logLines.slice(-60),
    info: {
      idb: idbOk,
      store: storeStatus(),
      aac: aacSupported,
      restricted: RESTRICTED,
      storageFull,
      jobs: jobs.map((j) => ({
        name: jobName(j),
        auto: !!j.auto,
        current: isCurrent(j),
        paused: !!j.paused,
        finished: j.finished,
        live: !!j.live,
        muted: j.segs.length,
        saved: j.saved.size,
        limitReached: !!j.limitReached,
        reasons: countReasons(j.segs),
      })),
    },
  });
}

/** savedChanged: audio was imported from a backup: used for parts still muted. */
async function onSavedChanged(m) {
  invalidateSavedTotal();
  for (const job of jobs) {
    if (job.vodKey !== m.vodKey) continue;
    job.saved = await loadSavedNums(job.vodKey);
    job.savedAll = false;
    for (const s of job.segs) if (!s.source && job.saved.has(s.num)) setResult(s, 'saved');
    if (job.finished) scheduleResult(job);
  }
}

/** saveNow: "Save it again" (or save it whole) on the VOD's page. */
function onSaveNow(m) {
  for (const job of jobs) {
    if (job.vodKey !== m.vodKey) continue;
    job.noSave = false;
    if (m.forceWhole) job.forceSave = true;
    job.savedAll = false;
  }
  for (const job of jobs) {
    if (job.vodKey !== m.vodKey || !isCurrent(job)) continue;
    sendResult(job);
    maybeSaveAll(job);
  }
}

/** pinSaved (the page instance stores it) and pinState: a VOD's saves were pinned or unpinned. */
async function onPin(m) {
  const pinned = !!m.pinned;
  for (const job of jobs) if (job.vodKey === m.vodKey) job.pinned = pinned;
  if (m.type === 'pinSaved' && IS_PAGE) {
    await updateVodInfo(m.vodKey, { pinned });
  }
  for (const job of jobs) if (job.vodKey === m.vodKey && job.finished) sendResult(job);
}

/** Dispatches a channel message to its handler, by `type`. */
async function onChannelMessage(ev) {
  const m = ev.data;
  if (!m) return;
  if (m.type === 'hello' && !m.where && (!m.tab || m.tab === TAB)) return onHello(m);
  if (m.type === 'master' && m.tab === TAB && m.vodBase) return onMaster(m);
  if (m.type === 'settings' && m.settings) onSettings(m);
  else if (m.type === 'deleteSaved' && m.vodKey) await onDeleteSaved(m);
  else if (m.type === 'position' && m.tab === TAB && typeof m.t === 'number') onPosition(m);
  else if (m.type === 'played' && m.tab === TAB && typeof m.from === 'number' && typeof m.to === 'number')
    await onPlayed(m);
  else if (m.type === 'diag-request' && m.id) await onDiagRequest(m);
  else if (m.type === 'savedChanged' && m.vodKey) await onSavedChanged(m);
  else if (m.type === 'saveNow' && m.vodKey) onSaveNow(m);
  else if ((m.type === 'pinSaved' || m.type === 'pinState') && m.vodKey) await onPin(m);
}

if (channel) {
  channel.addEventListener('message', onChannelMessage);
  post({ type: 'hello', where: WHERE });
}
