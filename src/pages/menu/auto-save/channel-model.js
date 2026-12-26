// Menu, Auto-save tab. Pure: from auto-save's state (background-state.js
// "autoState") and the settings to what the tab shows: one row per channel,
// the most relevant first, the counts, and what needs attention.
import { pictureUrl } from '../../page-parts/avatar.js';
import { goesFast } from '../../../common/channel-lasting.js';
import { timeAgo } from '../../../common/format.js';

/** An error counts as a problem this long (as the toolbar badge: run-results.js). */
const PROBLEM_HOURS = 36;
/** A subscriber-only VOD without a subscription is expected, not a problem. */
const SUB_ONLY = /subscriber-only/i;
/** The rows' kinds, in the order they are listed. */
const KINDS = ['saving', 'problem', 'live', 'recent', 'paused', 'quiet', 'leftOut'];

/** Why a subscriber-only VOD isn't saved. */
const subOnlyText = (error) =>
  /loads its code from the web/.test(error)
    ? "Subscriber-only: this TwitchNoSub version can't be used (see Help)"
    : /TwitchNoSub is installed/.test(error)
      ? 'Subscriber-only: TwitchNoSub could not open it'
      : 'Subscriber-only: needs a subscription (or TwitchNoSub)';

/** "All 90 parts saved", with what is missing and why. */
function savedText(rec) {
  const saved = rec.saved || 0,
    restorable = rec.restorable || 0;
  const gone = (rec.muted || 0) - restorable - (rec.tooBig || 0);
  const parts = `${restorable} part${restorable === 1 ? '' : 's'}`;
  if (!restorable && gone > 0) return 'Nothing left to save: Twitch deleted the sound';
  return [
    saved >= restorable ? `All ${parts} saved` : `${saved} of ${parts} saved`,
    gone > 0 && `${gone} already deleted by Twitch`,
    rec.tooBig && `${rec.tooBig} only in big files`,
    rec.limitReached && 'storage full',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What a VOD's record says: { text, tone: 'ok' | 'run' | 'bad' | '' }. */
export function vodStatus(rec) {
  if (rec.running) return { text: 'Saving…', tone: 'run' };
  if (rec.skip === 'deleted') return { text: 'You deleted its audio: left alone', tone: '' };
  if (rec.skip === 'watched') return { text: 'You watched it whole: left alone', tone: '' };
  if (rec.error)
    return SUB_ONLY.test(rec.error) ? { text: subOnlyText(rec.error), tone: '' } : { text: rec.error, tone: 'bad' };
  if (rec.muted) return { text: savedText(rec), tone: rec.saved && rec.saved >= rec.restorable ? 'ok' : '' };
  if (rec.lastRun || rec.done || rec.mutedSeconds === 0)
    return { text: rec.live ? 'Nothing muted so far' : 'Nothing muted', tone: '' };
  return { text: 'Waiting to be saved', tone: '' };
}

/** Each channel's VODs, the latest first: login -> [{ id, ...record }]. */
export function vodsByChannel(vods) {
  const out = new Map();
  for (const [id, rec] of Object.entries(vods || {})) {
    if (!out.has(rec.channel)) out.set(rec.channel, []);
    out.get(rec.channel).push(Object.assign({ id }, rec));
  }
  for (const list of out.values()) list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return out;
}

/** The channel's VODs that failed, or found the storage full, lately. */
const failedVods = (vods, now) =>
  vods.filter(
    (v) =>
      ((v.error && !SUB_ONLY.test(v.error)) || v.limitReached) &&
      !v.skip &&
      v.lastRun &&
      now - v.lastRun < PROBLEM_HOURS * 36e5,
  );

/**
 * One channel's row: { key, login, name, picture, kind, followed, live, fast, text,
 * tone, failed: VOD ids }.
 */
function rowOf(login, { ch, vods, followed, paused, leftOut, now }) {
  const latest = vods[0];
  const failed = failedVods(vods, now);
  const saving = vods.find((v) => v.running);
  const row = {
    key: login,
    login,
    name: ch.name || login,
    picture: pictureUrl(ch.picture),
    followed,
    live: !!latest && !!latest.live,
    fast: goesFast(ch),
    failed: failed.map((v) => v.id),
    latest: latest ? new Date(latest.createdAt).getTime() || 0 : 0,
  };
  const as = (kind, text, tone = '') => Object.assign(row, { kind, text, tone });
  if (leftOut) return as('leftOut', 'Left out of the channels you follow');
  if (paused) return as('paused', 'Paused: new VODs are not saved');
  if (saving) return as('saving', 'Saving…', 'run');
  if (ch.error) return as('problem', ch.error, 'bad');
  if (failed.length) return as('problem', vodStatus(failed[0]).text, 'bad');
  if (!latest)
    return as('quiet', ch.lastCheck ? `No recent VOD · checked ${timeAgo(ch.lastCheck)}` : 'Not checked yet');
  const { text, tone } = vodStatus(latest);
  return as(row.live ? 'live' : 'recent', latest.lastRun ? `${text} · ${timeAgo(latest.lastRun)}` : text, tone);
}

/**
 * Every channel's row, in order. `settings`: { autoChannels, autoFollowed,
 * leftOut, channelRules }; `followed`: the logins you follow.
 */
export function channelRows({ settings, followed, state, now = Date.now() }) {
  const own = settings.autoChannels || [];
  const leftOut = new Set(settings.leftOut || []);
  const rules = settings.channelRules || {};
  const logins = [...new Set(own.concat(settings.autoFollowed ? followed || [] : []))];
  for (const c of settings.autoFollowed ? leftOut : []) if (!logins.includes(c)) logins.push(c);
  const vods = vodsByChannel(state.vods);
  return logins
    .map((login) =>
      rowOf(login, {
        ch: (state.channels || {})[login] || {},
        vods: vods.get(login) || [],
        followed: !own.includes(login),
        paused: !!(rules[login] || {}).paused,
        leftOut: !own.includes(login) && leftOut.has(login),
        now,
      }),
    )
    .sort(
      (a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.latest - a.latest || a.login.localeCompare(b.login),
    );
}

/** The filters: name -> which rows it takes. */
export const FILTERS = {
  all: (r) => r.kind !== 'leftOut',
  live: (r) => r.live && !['paused', 'leftOut'].includes(r.kind),
  problem: (r) => r.kind === 'problem',
  paused: (r) => r.kind === 'paused',
  leftOut: (r) => r.kind === 'leftOut',
};
/** How many rows each filter takes. */
export const filterCounts = (rows) =>
  Object.fromEntries(Object.entries(FILTERS).map(([k, test]) => [k, rows.filter(test).length]));

/** How many channels are listed before "Show more". */
const FIRST = 15;
/**
 * The rows to list: { rows, more }. Without a search or a filter, the
 * channels with nothing to show, and those after the first 15, are only
 * counted (`more`) until `showAll`.
 */
export function pickRows(rows, { filter, text, showAll }) {
  const q = String(text || '')
    .trim()
    .toLowerCase();
  const picked = rows.filter(
    (r) => (FILTERS[filter] || FILTERS.all)(r) && (!q || r.login.includes(q) || r.name.toLowerCase().includes(q)),
  );
  if (q || showAll || filter !== 'all') return { rows: picked, more: 0 };
  const first = picked.filter((r) => r.kind !== 'quiet').slice(0, FIRST);
  return { rows: first, more: picked.length - first.length };
}

/** The problems, those with the same cause together, the latest channel first: [{ key, name, text, failed }]. */
export function groupProblems(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.kind !== 'problem') continue;
    const text = r.text.replace(/ · [^·]* ago$/, '');
    if (!by.has(text)) by.set(text, { key: text, names: [], text, failed: [] });
    by.get(text).names.push(r.name);
    by.get(text).failed.push(...r.failed);
  }
  return [...by.values()].map(({ key, names, text, failed }) => ({
    key,
    name: names.length > 2 ? `${names[0]} and ${names.length - 1} more channels` : names.join(' and '),
    text,
    failed,
  }));
}

/** What a run's progress says: { title, detail, percent }, or null when none is going (bridge.js PROGRESS). */
export function progressText(p) {
  if (!p || (!p.busy && !p.compressing)) return null;
  const active = p.active || [];
  if (!p.busy) {
    const { done = 0, total = 0 } = p.smaller || {};
    return {
      title: 'Making saved audio smaller',
      detail: total ? `${done} of ${total} parts` : 'Everything is saved',
      percent: total ? Math.min(100, Math.round((done / total) * 100)) : 0,
    };
  }
  const share = active.reduce((n, a) => n + (a.restorable ? Math.min(1, a.saved / a.restorable) : 0), 0);
  const names = [...new Set(active.map((a) => a.channel).filter(Boolean))];
  const total = p.total || active.length;
  const saved = active.reduce((n, a) => n + a.saved, 0);
  const parts = active.reduce((n, a) => n + a.restorable, 0);
  return {
    title: names.length ? `Saving ${names.join(' and ')}` : 'Saving',
    detail: [
      parts ? `${saved} of ${parts} parts` : 'Checking what Twitch still has',
      `${p.done || 0} of ${total} VODs done`,
    ].join(' · '),
    percent: total ? Math.min(100, Math.round((((p.done || 0) + share) / total) * 100)) : 0,
  };
}
