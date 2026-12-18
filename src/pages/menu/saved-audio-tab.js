// Popup: the Saved audio tab. Saved audio lives in twitch.tv's storage, which
// only a Twitch page can read: the list shown first is the extension's copy
// ("savedCache", kept up to date by every www.twitch.tv page: bridge.js), then
// a fresher one from an open Twitch tab, if any. Viewing never opens a tab;
// deleting, pinning and compressing do when none is open (askBackground).
import { gqlJson } from '../../common/twitch-names.js';
import { h as el } from '../../common/dom.js';
import { $, api, askBackground, BACKUP_URL } from '../page-parts/background-request.js';
import { confirmBox } from '../page-parts/confirm-box.js';
import { mb, timeAgo } from '../../common/format.js';

const sessionStore = api.storage.session || api.storage.local;
let lastReply = null;
let deletedVodIds = new Set();

/** Asks Twitch which saved VODs it deleted (kept 15 minutes; offline: skipped). */
async function checkDeletedVods(vods) {
  const ids = [
    ...new Set(
      (vods || [])
        .map((v) => v.vodId)
        .filter(Boolean)
        .map(String),
    ),
  ];
  if (!ids.length) return;
  try {
    const { deletedVodCacheV2 } = await sessionStore.get({ deletedVodCacheV2: null });
    if (
      deletedVodCacheV2 &&
      Date.now() - deletedVodCacheV2.at < 15 * 60 * 1000 &&
      ids.every((id) => deletedVodCacheV2.checked.includes(id))
    ) {
      deletedVodIds = new Set(deletedVodCacheV2.missing);
      return;
    }
    const missing = [];
    for (let i = 0; i < ids.length; i += 25) {
      const chunk = ids.slice(i, i + 25);
      const query =
        'query {\n' + chunk.map((id, j) => `v${j}: video(id: ${JSON.stringify(id)}) { id }`).join('\n') + '\n}';
      const body = await gqlJson(query);
      if (!body || body.errors || !body.data || typeof body.data !== 'object') return;
      chunk.forEach((id, j) => {
        if ('v' + j in body.data && body.data['v' + j] === null) missing.push(id);
      });
    }
    deletedVodIds = new Set(missing);
    await sessionStore.set({ deletedVodCache: null, deletedVodCacheV2: { at: Date.now(), checked: ids, missing } });
  } catch (e) {}
}

/**
 * One line per VOD: "18 nov. · 94 / 108 parts · 19 MB", plus why the rest
 * isn't saved when that's known.
 * "Dec 12".
 */
const shortDay = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
/**
 * Dev version only (a temporary or unpacked install): why parts weren't
 * saved, from the VOD's check history (store-worker/saved-db.js noteVodCheck):
 * deleted before any check could save them, or lost between two checks
 * (saving too late, e.g. the computer asleep). Hover for every check.
 */
let devMode = false;
api.storage.local
  .get({ devInstall: false })
  .then((r) => {
    devMode = !!r.devInstall;
    if (devMode && lastReply) render(lastReply);
  })
  .catch(() => {});
/** A duration in minutes or hours, for the dev lines. */
const span = (ms) =>
  ms < 36e5 ? `${Math.max(0, Math.round(ms / 6e4))} min` : `${(ms / 36e5).toFixed(ms < 36e6 ? 1 : 0)} h`;
/** The dev version's lines under a VOD: what its checks found, or null. */
function devLines(v) {
  const checks = devMode && v.dev && v.dev.checks;
  if (!checks || !checks.length) return null;
  const first = checks[0];
  const when =
    first.live || !first.endedAt || first.at < first.endedAt
      ? 'while live'
      : `${span(first.at - first.endedAt)} after the stream`;
  const firstDeleted = checks.reduce((n, c) => n + c.firstDeleted, 0);
  const late = checks.filter((c) => c.lost > 0);
  const lost = late.reduce((n, c) => n + c.lost, 0);
  const text =
    `dev · ${checks.length} check(s), first recorded ${when} · ${firstDeleted} already deleted when first seen · ` +
    (lost
      ? `${lost} lost between checks (after a gap of ${late.map((c) => span(c.gap)).join(', ')})`
      : 'none lost between checks');
  const time = (t) =>
    new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const detail = checks
    .map(
      (c) =>
        `${time(c.at)} (${c.auto ? 'auto-save' : 'player'}${c.gap ? `, ${span(c.gap)} after the previous` : ''}): ` +
        `${c.restorable}/${c.muted} restorable, ${c.firstDeleted} deleted when first seen, ${c.lost} lost`,
    )
    .join('\n');
  return { text, detail };
}

/** A VOD's lines in the list: when, how many parts, how big, and why not all. */
function vodLines(v) {
  const parts = v.muted ? `${v.segments} / ${v.muted} parts` : `${v.segments} parts`;
  const main = `${v.streamedAt ? shortDay(v.streamedAt) : '?'} · ${parts} · ${mb(v.bytes)}`;
  const why = [];
  if (v.vodId && deletedVodIds.has(String(v.vodId))) why.push('deleted on Twitch');
  if (v.muted) {
    const before = v.muted - (v.restorable || 0);
    const notYet = (v.restorable || 0) - v.segments;
    if (before > 0) why.push(`${before} deleted by Twitch before saving`);
    if (notYet > 0) why.push(`${notYet} not saved yet`);
  }
  const url =
    v.vodId && !deletedVodIds.has(String(v.vodId))
      ? `https://www.twitch.tv/videos/${encodeURIComponent(v.vodId)}`
      : null;
  return { main, why: why.join(' · '), title: v.title || '', url };
}

/**
 * Draws the list: one collapsible group per channel, biggest first; the first
 * one open. With no copy yet (first run, before any Twitch page was opened),
 * a button reads it once, on request.
 */
function render(reply) {
  lastReply = reply;
  const box = $('saved');
  const storage = $('storage');
  const deadBox = $('deadNotice');
  box.replaceChildren();
  storage.replaceChildren();
  deadBox.replaceChildren();
  deadBox.hidden = true;
  $('deleteAll').hidden = true;
  $('savedCount').textContent = '';
  if (reply.never) {
    $('savedFilter').hidden = true;
    box.append(
      el(
        'p',
        { class: 'muted' },
        "Saved audio is kept in twitch.tv's storage. Open any Twitch page once and it shows up here.",
      ),
      el(
        'button',
        {
          type: 'button',
          onclick: async (e) => {
            e.target.disabled = true;
            e.target.textContent = 'Reading…';
            render(await askBackground('list'));
          },
        },
        'Read it now',
      ),
    );
    return;
  }
  if (reply.error) {
    $('savedFilter').hidden = true;
    box.append(
      el(
        'p',
        { class: 'muted' },
        reply.noAccess
          ? "The extension isn't allowed on twitch.tv, where saved audio is stored: click Allow at the top."
          : "Couldn't reach www.twitch.tv to read the saved audio. Try again in a moment.",
      ),
    );
    return;
  }
  const allVods = (reply.vods || []).sort((a, b) => b.savedAt - a.savedAt);
  $('savedCount').textContent = allVods.length ? String(allVods.length) : '';
  $('savedFilter').hidden = allVods.length < 6;

  const total = allVods.reduce((n, v) => n + v.bytes, 0);
  const pinnedBytes = allVods.filter((v) => v.pinned).reduce((n, v) => n + v.bytes, 0);
  const limit = Number($('maxStorageMB').value) * 1e6;
  const pct = limit ? Math.min(100, Math.round((total / limit) * 100)) : 0;
  const pinnedPct = limit ? Math.min(100, Math.round((pinnedBytes / limit) * 100)) : 0;
  const freePct = Math.max(0, pct - pinnedPct);
  const quotaBytes = Number(reply.quota) || 0;
  const storageNodes = [
    el(
      'div',
      { class: 'line' },
      el(
        'span',
        null,
        el('b', null, mb(total)),
        ` · ${allVods.length} VOD${allVods.length === 1 ? '' : 's'}`,
        pinnedBytes > 0 ? ` (${mb(pinnedBytes)} pinned)` : '',
      ),
      el('span', null, limit ? `limit ${limit >= 1e9 ? limit / 1e9 + ' GB' : mb(limit)}` : 'no limit'),
    ),
    limit
      ? el(
          'div',
          { class: 'meter', role: 'img', 'aria-label': `${pct}% of the storage limit used` },
          pinnedPct
            ? el('div', { class: 'pinned-fill', style: `width:${pinnedPct}%`, title: `Pinned: ${mb(pinnedBytes)}` })
            : null,
          freePct ? el('div', { class: 'evictable-fill', style: `width:${freePct}%` }) : null,
        )
      : null,
    quotaBytes > 0 && (limit === 0 || quotaBytes < limit) && quotaBytes - total < 200e6
      ? el('small', { class: 'note' }, `Browser storage quota here is ${mb(quotaBytes)}.`)
      : null,
  ].filter(Boolean);
  storage.append(...storageNodes);
  if (reply.cached && reply.at)
    storage.append(
      el(
        'small',
        { class: 'note', title: "The extension's copy of the list, from the last Twitch page it saw" },
        `Updated ${timeAgo(reply.at)}`,
      ),
    );

  if (!allVods.length) {
    box.append(
      el(
        'p',
        { class: 'muted' },
        $('saveAudio').checked
          ? 'Nothing saved yet. Open a VOD soon after the stream and its muted parts are saved automatically.'
          : 'Nothing saved.',
      ),
    );
    return;
  }

  {
    const deadUnpinned = allVods.filter((v) => !v.pinned && v.vodId && deletedVodIds.has(String(v.vodId)));
    if (deadUnpinned.length) {
      const deadBytes = deadUnpinned.reduce((n, v) => n + v.bytes, 0);
      deadBox.hidden = false;
      deadBox.append(
        el(
          'small',
          { class: 'muted' },
          `${deadUnpinned.length} VOD${deadUnpinned.length > 1 ? 's' : ''} deleted on Twitch (${mb(deadBytes)})`,
        ),
        el(
          'button',
          {
            type: 'button',
            onclick: async () => {
              render(
                await change(
                  'delete',
                  deadUnpinned.map((v) => v.vod),
                ),
              );
            },
          },
          'Clean up',
        ),
      );
    }
  }

  const q = String($('savedFilter').value || '')
    .trim()
    .toLowerCase();
  const vods = q
    ? allVods.filter(
        (v) =>
          String(v.channel || '')
            .toLowerCase()
            .includes(q) ||
          String(v.title || '')
            .toLowerCase()
            .includes(q),
      )
    : allVods;
  if (!vods.length) {
    box.append(el('p', { class: 'muted' }, `No saved VOD matching "${$('savedFilter').value}".`));
    $('deleteAll').hidden = false;
    return;
  }

  const groups = new Map();
  for (const v of vods) {
    const k = v.channel || 'Unknown channel';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(v);
  }
  const ordered = [...groups].sort(
    (a, b) => b[1].reduce((n, v) => n + v.bytes, 0) - a[1].reduce((n, v) => n + v.bytes, 0),
  );
  ordered.forEach(([channel, list], gi) => {
    const bytes = list.reduce((n, v) => n + v.bytes, 0);
    const body = el('div', { class: 'body' });
    for (const v of list) {
      const { main, why, title, url } = vodLines(v);
      const dev = devLines(v);
      const titleNode = title
        ? url
          ? el(
              'a',
              { class: 'vod-title', href: url, target: '_blank', rel: 'noopener', title: `Open "${title}" on Twitch` },
              title,
            )
          : el('div', { class: 'vod-title', title }, title)
        : null;
      const link = url
        ? el(
            'a',
            {
              class: 'vod-link',
              href: url,
              target: '_blank',
              rel: 'noopener',
              title: title ? `Open "${title}" on Twitch` : 'Open this VOD on Twitch',
            },
            ' ↗',
          )
        : null;
      body.append(
        el(
          'div',
          { class: 'item' + (v.pinned ? ' pinned' : '') },
          el(
            'div',
            { class: 'grow' },
            titleNode,
            el('div', null, main, v.pinned ? ' · 📌' : '', link),
            why ? el('small', null, why) : null,
            dev ? el('small', { class: 'dev', title: dev.detail }, dev.text) : null,
          ),
          el(
            'span',
            { class: 'buttons' },
            el(
              'button',
              {
                type: 'button',
                class: 'icon',
                title: v.pinned ? 'Unpin: allow automatic deletion again' : 'Pin: never delete it automatically',
                'aria-label': v.pinned ? `Unpin ${channel}'s VOD` : `Pin ${channel}'s VOD`,
                'aria-pressed': String(!!v.pinned),
                onclick: async () => render(await change('pin', [v.vod], !v.pinned)),
              },
              v.pinned ? '📌' : '📍',
            ),
            el(
              'button',
              {
                type: 'button',
                class: 'icon',
                title: 'Export this VOD to a file',
                'aria-label': `Export ${channel}'s VOD`,
                onclick: () => {
                  api.tabs.create({ url: `${BACKUP_URL}&vod=${encodeURIComponent(v.vod)}` });
                  window.close();
                },
              },
              '⤓',
            ),
            el(
              'button',
              {
                type: 'button',
                class: 'icon',
                title: 'Delete this saved audio',
                'aria-label': `Delete saved audio for ${channel}`,
                onclick: async () => render(await change('delete', [v.vod])),
              },
              '✕',
            ),
          ),
        ),
      );
    }
    const unpinned = allVods.filter((v) => v.channel === channel && !v.pinned);
    if (channel !== 'Unknown channel' && list.length > 1 && unpinned.length) {
      body.append(
        el(
          'div',
          { class: 'group-actions' },
          el(
            'button',
            {
              type: 'button',
              class: 'link',
              title: `Delete all saved audio of ${channel} (pinned VODs are kept)`,
              onclick: async () => {
                const pinned = allVods.some((v) => v.channel === channel && v.pinned);
                if (
                  !(await confirmBox({
                    title: `Delete ${channel}'s saved audio?`,
                    text: `${amount(unpinned)}${pinned ? ' Pinned VODs are kept.' : ''} ${GONE_FOR_GOOD}`,
                    button: 'Delete',
                  }))
                )
                  return;
                render(
                  await change(
                    'delete',
                    unpinned.map((v) => v.vod),
                  ),
                );
              },
            },
            `Delete all ${channel}`,
          ),
        ),
      );
    }
    const details = el(
      'details',
      { class: 'group' },
      el(
        'summary',
        null,
        el('span', { class: 'name' }, channel),
        el('small', null, `${list.length} VOD${list.length > 1 ? 's' : ''} · ${mb(bytes)}`),
      ),
      body,
    );
    if (gi === 0 || ordered.length <= 2) details.open = true;
    box.append(details);
  });
  $('deleteAll').hidden = false;
}

$('savedFilter').addEventListener('input', () => {
  if (lastReply) render(lastReply);
});

/** The saved VODs and the storage quota, as render() wants them. */
const readList = () => askBackground('list');
/** The extension's copy of the list, marked `cached`, or null. */
const readCopy = async () => {
  const { savedCache } = await api.storage.local.get({ savedCache: null });
  return savedCache ? Object.assign({ cached: true }, savedCache) : null;
};

/**
 * Deletes or pins saved VODs (open Twitch tabs are told by the page that
 * does it), and gives the new list.
 */
const change = (what, vodKeys, pinned) =>
  vodKeys.length ? askBackground(what, { vodKeys, pinned: !!pinned }) : readList();

/** "3 VODs, 27 MB." */
const amount = (vods) =>
  `${vods.length} VOD${vods.length === 1 ? '' : 's'}, ${mb(vods.reduce((n, v) => n + v.bytes, 0))}.`;
const GONE_FOR_GOOD = 'If Twitch has already deleted the original sound, those VODs will be muted again.';

/** Shows the saved list: the copy kept, then a fresher list from a Twitch tab that's already open (never opens one). */
export async function loadSavedList() {
  const copy = await readCopy();
  if (copy) render(copy);
  const live = await askBackground('list', null, false);
  const reply = live && Array.isArray(live.vods) ? live : copy || (live && live.noAccess ? live : { never: true });
  if (reply !== copy) render(reply);
  if (reply && Array.isArray(reply.vods) && reply.vods.length) {
    await checkDeletedVods(reply.vods);
    if (deletedVodIds.size) render(reply);
  }
}

$('deleteAll').addEventListener('click', async () => {
  const vods = (lastReply && lastReply.vods) || [];
  const pinned = vods.filter((v) => v.pinned).length;
  if (
    !(await confirmBox({
      title: 'Delete all saved audio?',
      text: `${amount(vods)}${pinned ? ` This includes ${pinned} pinned.` : ''} ${GONE_FOR_GOOD}`,
      button: 'Delete all',
    }))
  )
    return;
  render(
    await change(
      'delete',
      vods.map((v) => v.vod),
    ),
  );
});

// Export / import happen on a twitch.tv page, where the saved audio lives.
$('backup').addEventListener('click', () => {
  api.tabs.create({ url: BACKUP_URL });
  window.close();
});

// The copy changed (a Twitch page saved or deleted something): show it,
// unless a fresher answer from a tab is on screen.
api.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.savedCache || !loaded || (lastReply && !lastReply.cached && !lastReply.never))
    return;
  readCopy().then((copy) => {
    if (copy) render(copy);
  });
});

/** Saved audio is read when its tab is shown. */
let loaded = false;
document.addEventListener('vu-tab', (e) => {
  if (e.detail === 'saved' && !loaded) {
    loaded = true;
    loadSavedList();
  }
});
// (tab-bar.js ran first: the Saved tab may already be the one shown.)
if ($('panel-saved') && !$('panel-saved').hidden) {
  loaded = true;
  loadSavedList();
}
/** After a settings change: only if it's already loaded. */
export const reloadSaved = () => (loaded ? loadSavedList() : Promise.resolve());
