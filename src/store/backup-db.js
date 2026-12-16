// Storage worker: backup files (export and import), run next to the database.
import { log } from './log.js';
import { audioRange, idb } from './db.js';
import { addRecords, listSaved } from './saved-db.js';
import { FORMATS } from '../storage/records.js';

// ---- backup files ------------------------------------------------------
// One file holds any number of saved VODs:
//   "VODUNMUTER-BACKUP\n"  then a 4-byte little-endian header length,
//   the header (JSON), then the raw audio bytes the header points to.
// Binary fields of a record are written as { $bin: [offset, length] }.
const BACKUP_MAGIC = 'VODUNMUTER-BACKUP\n';
const BACKUP_FORMAT = 1;
const MAX_HEADER_BYTES = 64 * 1024 * 1024; // 64 MB cap before reading/parsing JSON
const BATCH = 40; // parts read or written at a time
const AUDIO_KEY_RE = /^([A-Za-z0-9_-]+)\|(\d+)$/;

export function exportSaved(vodKeys, extra) {
  const run = () => exportSavedUnlocked(vodKeys, extra);
  const locks = typeof navigator !== 'undefined' && navigator.locks;
  return locks ? locks.request('vod-unmuter-compress', run) : run();
}

async function exportSavedUnlocked(vodKeys, extra) {
  const vods = (await listSaved()).filter((v) => !vodKeys || vodKeys.includes(v.vod));
  const header = { format: BACKUP_FORMAT, app: 'Twitch VOD Unmuter', exported: Date.now(), vods, audio: [] };
  if (extra && extra.settings && typeof extra.settings === 'object') header.settings = extra.settings;
  if (extra && Array.isArray(extra.autoChannels)) header.autoChannels = extra.autoChannels;
  const blobs = [];
  let offset = 0;
  for (const v of vods) {
    const keys = (await idb('audio', 'readonly', (audio, out) => {
      const k = audio.getAllKeys(audioRange(v.vod));
      k.onsuccess = () => { out.value = k.result; };
    })) || [];
    // A few parts at a time, each batch its own Blob: the browser can keep
    // those on disk, so a big VOD's sound is never all in memory.
    for (let i = 0; i < keys.length; i += BATCH) {
      const batch = keys.slice(i, i + BATCH);
      const values = (await idb('audio', 'readonly', (audio, out) => {
        out.value = [];
        batch.forEach((key, n) => { const r = audio.get(key); r.onsuccess = () => { out.value[n] = r.result; }; });
      })) || [];
      const parts = [];
      batch.forEach((key, n) => {
        if (!values[n]) return; // deleted meanwhile
        const rec = {};
        for (const [name, value] of Object.entries(values[n])) {
          if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
            const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
            rec[name] = { $bin: [offset, bytes.byteLength] };
            parts.push(bytes);
            offset += bytes.byteLength;
          } else rec[name] = value;
        }
        header.audio.push({ key, rec });
      });
      blobs.push(new Blob(parts));
    }
  }
  const head = new TextEncoder().encode(JSON.stringify(header));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, head.byteLength, true);
  const blob = new Blob([BACKUP_MAGIC, len, head].concat(blobs), { type: 'application/octet-stream' });
  log('info', `backup file made: ${vods.length} VOD(s), ${header.audio.length} parts, ${(offset / 1e6).toFixed(1)} MB of sound` + (vodKeys ? ` (chosen: ${vodKeys.length})` : ' (everything saved)'));
  return { blob, vods: vods.length, segments: header.audio.length, bytes: offset };
}

export async function readBackupHeader(file) {
  const magicLen = BACKUP_MAGIC.length;
  if (!file || typeof file.size !== 'number' || file.size < magicLen + 4) {
    throw new Error('This is not a VOD Unmuter backup file.');
  }
  const start = new Uint8Array(await file.slice(0, magicLen + 4).arrayBuffer());
  if (new TextDecoder().decode(start.subarray(0, magicLen)) !== BACKUP_MAGIC) throw new Error('This is not a VOD Unmuter backup file.');
  const headLen = new DataView(start.buffer).getUint32(magicLen, true);
  if (!headLen || headLen > MAX_HEADER_BYTES || magicLen + 4 + headLen > file.size) {
    throw new Error('This backup file is damaged or incomplete.');
  }
  const head = JSON.parse(new TextDecoder().decode(await file.slice(magicLen + 4, magicLen + 4 + headLen).arrayBuffer()));
  if (!head || head.format !== BACKUP_FORMAT || !Array.isArray(head.vods) || !Array.isArray(head.audio)) {
    throw new Error('This backup was made by a newer version of the extension, or is damaged.');
  }
  return { head, dataStart: magicLen + 4 + headLen };
}

function validateBackupRanges(audio, dataStart, fileSize) {
  for (const entry of audio) {
    if (!entry || !entry.rec || typeof entry.rec !== 'object') continue;
    for (const value of Object.values(entry.rec)) {
      if (!value || !Array.isArray(value.$bin)) continue;
      if (value.$bin.length !== 2) throw new Error('The backup file is damaged.');
      const [off, len] = value.$bin;
      if (!Number.isSafeInteger(off) || !Number.isSafeInteger(len) || off < 0 || len < 0 || dataStart + off + len > fileSize) {
        throw new Error('The backup file is incomplete.');
      }
    }
  }
}

// Adds what is in the file. Segments already saved here are kept as they
// are. Returns { vods, added, skipped, bytes, vodKeys, storageFull? }.
export async function importSaved(file, onProgress) {
  const { head, dataStart } = await readBackupHeader(file);
  // Validate every binary range before writing any record to IndexedDB.
  validateBackupRanges(head.audio, dataStart, file.size);
  const vodMeta = new Map(head.vods.filter((v) => v && typeof v.vod === 'string').map((v) => [v.vod, v]));
  const result = { vods: new Set(), added: 0, skipped: 0, bytes: 0 };
  let hitQuota = false;
  for (let i = 0; i < head.audio.length; i += BATCH) {
    // Read the bytes first: an IndexedDB transaction can't wait for file reads.
    const batch = [];
    let batchBad = 0;
    for (const entry of head.audio.slice(i, i + BATCH)) {
      const m = entry && typeof entry.key === 'string' && entry.key.match(AUDIO_KEY_RE);
      if (!m || !entry.rec || typeof entry.rec !== 'object') { batchBad++; continue; }
      const rec = {};
      for (const [name, value] of Object.entries(entry.rec)) {
        if (value && Array.isArray(value.$bin)) {
          const [off, len] = value.$bin;
          rec[name] = new Uint8Array(await file.slice(dataStart + off, dataStart + off + len).arrayBuffer());
          if (rec[name].byteLength !== len) throw new Error('The backup file is incomplete.');
        } else rec[name] = value;
      }
      // Only current formats (storage/records.js): 1.x's uncompressed one isn't read anymore.
      if (!FORMATS.has(rec.fmt) || !(rec.data instanceof Uint8Array)) { batchBad++; continue; }
      batch.push({ key: entry.key, vod: m[1], rec });
    }
    const r = await addRecords(batch, vodMeta);
    if (r.quotaExceeded) { hitQuota = true; break; }
    result.added += r.added;
    result.skipped += r.skipped + batchBad;
    result.bytes += r.bytes;
    for (const v of r.vods) result.vods.add(v);
    if (onProgress) onProgress(Math.min(i + BATCH, head.audio.length), head.audio.length);
  }
  log('info', `backup file read${Number.isFinite(head.exported) ? ` (made ${new Date(head.exported).toISOString().slice(0, 16).replace('T', ' ')} UTC)` : ''}: ${result.added} part(s) added, ` +
    `${(result.bytes / 1e6).toFixed(1)} MB, ${result.vods.size} VOD(s) · ${result.skipped} skipped (already saved here, damaged, or in 1.x's old format)` +
    (hitQuota ? ' · stopped: storage is full' : ''));
  const out = { vods: result.vods.size, added: result.added, skipped: result.skipped, bytes: result.bytes, vodKeys: [...result.vods] };
  if (hitQuota) out.storageFull = true;
  return out;
}
