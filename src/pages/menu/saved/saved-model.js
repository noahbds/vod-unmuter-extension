// Menu, Saved tab. Pure: from the saved VODs to what the list shows (which
// ones, in which order, what each says). `about` is what is known besides
// the list: { gone: Set of VOD ids deleted on Twitch, played: watchedVods,
// keepDays, rules: channelRules, limit: bytes, 0 for none }.
import { mb } from '../../../common/format.js';
import { playedSeconds, watchedWhole } from '../../../common/watched-ranges.js';

/** Close to the storage limit from this share of it. */
const NEARLY_FULL = 0.85;

/** Bytes as "3.4 MB", or "1.35 GB" from a gigabyte. */
export const size = (bytes) => (bytes >= 1e9 ? `${Number((bytes / 1e9).toFixed(2))} GB` : mb(bytes));
/** The bytes of these VODs, added up. */
export const bytesOf = (vods) => vods.reduce((n, v) => n + (v.bytes || 0), 0);
/** "3 VODs, 27 MB". */
export const amount = (vods) => `${vods.length} VOD${vods.length === 1 ? '' : 's'}, ${size(bytesOf(vods))}`;

/**
 * How much of a VOD's muted sound is saved: { total, saved, left (Twitch
 * still had it at the last check, not saved), lost (deleted by Twitch), text }.
 */
export function coverage(v) {
  const saved = v.segments || 0;
  const total = Math.max(v.muted || 0, saved);
  const lost = Math.min(total - saved, Math.max(0, (v.muted || 0) - (v.restorable || 0)));
  const left = total - saved - lost;
  const parts = (n) => `${n} part${n === 1 ? '' : 's'}`;
  const text =
    saved === total
      ? v.muted
        ? `All ${parts(total)} saved`
        : `${parts(saved)} saved`
      : [`${saved} of ${parts(total)} saved`, left && `${left} not saved yet`, lost && `${lost} deleted by Twitch`]
          .filter(Boolean)
          .join(' · ');
  return { total, saved, left, lost, text };
}

/** Whether Twitch deleted the VOD. */
export const isGone = (v, about) => !!v.vodId && about.gone.has(String(v.vodId));
/** How much of the VOD was played, 0 to 100, or null when it isn't known. */
export function watchedPercent(v, about) {
  const w = v.vodId && about.played[v.vodId];
  return w && w.length > 0 ? Math.min(100, Math.round((playedSeconds(w.played, w.length) / w.length) * 100)) : null;
}
/** Whether the VOD was watched whole. */
const isWatched = (v, about) => {
  const w = v.vodId && about.played[v.vodId];
  return !!w && watchedWhole(w.played, w.length);
};

/** When a VOD's audio is deleted automatically, or null: pinned, or kept always. */
export function deletedOn(v, about) {
  const rule = about.rules[String(v.channel || '').toLowerCase()];
  const days = rule && rule.keepDays !== undefined ? rule.keepDays : about.keepDays;
  return v.pinned || !days || !v.savedAt ? null : v.savedAt + days * 864e5;
}

/** The filters: name -> which VODs it takes. */
export const FILTERS = {
  all: () => true,
  pinned: (v) => !!v.pinned,
  incomplete: (v) => coverage(v).saved < coverage(v).total,
  watched: isWatched,
  gone: isGone,
};
/** How many VODs each filter takes. */
export const filterCounts = (vods, about) =>
  Object.fromEntries(Object.entries(FILTERS).map(([k, test]) => [k, vods.filter((v) => test(v, about)).length]));

/** The orders: name -> compare(a, b, about). */
const ORDERS = {
  newest: (a, b) => (b.streamedAt || b.savedAt) - (a.streamedAt || a.savedAt),
  biggest: (a, b) => b.bytes - a.bytes,
  expiring: (a, b, about) =>
    (deletedOn(a, about) ?? Infinity) - (deletedOn(b, about) ?? Infinity) || a.savedAt - b.savedAt,
};

/** The VODs to list: `view` is { text, filter, order, channel }. */
export function pickVods(vods, view, about) {
  const words = String(view.text || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const test = FILTERS[view.filter] || FILTERS.all;
  const order = ORDERS[view.order] || ORDERS.newest;
  return vods
    .filter((v) => {
      if (view.channel && v.channel !== view.channel) return false;
      const text = `${v.channel || ''} ${v.title || ''}`.toLowerCase();
      return words.every((w) => text.includes(w)) && test(v, about);
    })
    .sort((a, b) => order(a, b, about) || 0);
}

/** VODs per channel, the biggest first: [{ channel, vods, bytes }]. */
export function byChannel(vods) {
  const groups = new Map();
  for (const v of vods) {
    const channel = v.channel || 'Unknown channel';
    if (!groups.has(channel)) groups.set(channel, []);
    groups.get(channel).push(v);
  }
  return [...groups]
    .map(([channel, list]) => ({ channel, vods: list, bytes: bytesOf(list) }))
    .sort((a, b) => b.bytes - a.bytes);
}

/**
 * The storage used: { total, pinned, percent and pinnedPercent of the limit
 * (0 without one), next: the VODs deleted first when it is full, once it
 * nearly is (store-worker/saved-db.js makeRoom: oldest saves first) }.
 */
export function storageUse(vods, limit) {
  const total = bytesOf(vods);
  const pinned = bytesOf(vods.filter((v) => v.pinned));
  const percent = (n) => (limit ? Math.min(100, (n / limit) * 100) : 0);
  const next =
    limit && total >= limit * NEARLY_FULL
      ? vods
          .filter((v) => !v.pinned)
          .sort((a, b) => a.savedAt - b.savedAt)
          .slice(0, 3)
      : [];
  return { total, pinned, percent: percent(total), pinnedPercent: percent(pinned), next };
}
