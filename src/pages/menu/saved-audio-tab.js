// Menu: the Saved tab. Saved audio lives in twitch.tv's storage, which only a
// Twitch page can read: the list shown first is the extension's copy
// ("savedCache", kept up to date by every www.twitch.tv page: bridge.js), then
// a fresher one from an open Twitch tab, if any. Viewing never opens a tab;
// changing something does when none is open (askBackground). Parts: saved/.
import { h as el } from '../../common/dom.js';
import { canEncodeAac } from '../../common/aac-config.js';
import { VU_DELETE_LATER } from '../../common/messages.js';
import { $, api, askBackground, BACKUP_URL } from '../page-parts/background-request.js';
import { confirmBox } from '../page-parts/confirm-box.js';
import { filterChips } from '../page-parts/filter-chips.js';
import { keyedList, onceAFrame } from '../page-parts/keyed-list.js';
import { isWide, openSheet } from '../page-parts/sheet.js';
import { saveNow } from './auto-save/channel-actions.js';
import { selectionBar, undoBar } from './saved/bottom-bars.js';
import { channelFaces, faceOf } from './saved/channel-faces.js';
import { deletedOnTwitch } from './saved/deleted-on-twitch.js';
import { amount, byChannel, filterCounts, pickVods, size } from './saved/saved-model.js';
import { storageBar } from './saved/storage-bar.js';
import { groupRow, vodDetails, vodItem, vodRow } from './saved/vod-list.js';

/** How many VODs are drawn at first, and more at each "Show more". */
const PAGE = 100;
/** Where the order is remembered (fine to lose). */
const ORDER_KEY = 'vu-saved-order';
/** The order until another one is chosen. */
const DEFAULT_ORDER = 'channel';
const SETTINGS = { keepDays: 60, maxStorageMB: 5000, saveQuality: 'high', saveAudio: true, channelRules: {} };
const STORED = { savedCache: null, watchedVods: {}, pendingDelete: [], devInstall: false };
/** What was read last. `list`: { vods, quota, cached?, at? }, { never } or { error, noAccess? }. */
let settings = SETTINGS,
  stored = STORED,
  list = null,
  gone = new Set(),
  faces = {},
  smaller = false;
/** What is shown. */
const view = { filter: 'all', order: DEFAULT_ORDER, channel: null, chosen: null, most: PAGE };
/** The ticked VODs' keys, and the channels open in the list by channel. */
const ticked = new Set(),
  openGroups = new Set();
/** The VODs listed now, by key. */
let byKey = new Map();
/** The open details panel, when the page has no room for the column: { key, box, close }. */
let sheet = null;

/** The saved VODs, without those being deleted. */
function savedVods() {
  const leaving = new Set(stored.pendingDelete.flatMap((x) => x.vodKeys));
  return ((list && list.vods) || []).filter((v) => !leaving.has(v.vod));
}
/** What is known besides the list (saved-model.js). */
const about = () => ({
  gone,
  faces,
  dev: !!stored.devInstall,
  played: stored.watchedVods,
  keepDays: Number(settings.keepDays) || 0,
  rules: settings.channelRules,
});

/** Says what is going on, or what went wrong, above the list. */
function say(text, bad) {
  $('savedSaid').hidden = !text;
  $('savedSaid').textContent = text || '';
  $('savedSaid').classList.toggle('status-bad', !!bad);
}
/** Why a request to a Twitch tab failed. */
const whyNot = (reply) =>
  reply.noAccess
    ? "The extension isn't allowed on twitch.tv, where saved audio is stored: click Allow at the top."
    : "Couldn't reach www.twitch.tv, where saved audio is stored. Try again in a moment.";

/** Asks a Twitch tab to change something, saying `doing` meanwhile. Gives its reply, or null when it failed. */
async function change(doing, action, extra) {
  say(doing);
  const reply = await askBackground(action, extra);
  if (!reply || !Array.isArray(reply.vods)) {
    say(whyNot(reply || {}), true);
    return null;
  }
  say('');
  list = reply;
  draw();
  return reply;
}

const on = {
  vod: (key) => byKey.get(key),
  about,
  tick(key, yes) {
    if (yes) ticked.add(key);
    else ticked.delete(key);
    draw();
  },
  tickAll() {
    for (const v of pickedNow()) ticked.add(v.vod);
    draw();
  },
  clear() {
    ticked.clear();
    draw();
  },
  group(channel) {
    if (!openGroups.delete(channel)) openGroups.add(channel);
    draw();
  },
  choose(key) {
    if (!isWide()) return;
    view.chosen = key;
    draw();
  },
  details(key) {
    if (isWide()) {
      on.choose(key);
      return;
    }
    const box = el('div');
    sheet = { key, box };
    drawDetails();
    sheet.close = openSheet('VOD details', box);
  },
  pin: (vods, pinned) => change(pinned ? 'Pinning…' : 'Unpinning…', 'pin', { vodKeys: vods.map((v) => v.vod), pinned }),
  /** Deleted in 30 seconds by the background, unless undone (background/delete-later.js). */
  async remove(vods) {
    if (sheet && sheet.close) sheet.close();
    const reply = await api.runtime
      .sendMessage({ vu: VU_DELETE_LATER, vodKeys: vods.map((v) => v.vod) })
      .catch(() => null);
    if (!reply || reply.error) say("Couldn't delete it. Try again.", true);
    for (const v of vods) ticked.delete(v.vod);
  },
  /** On a twitch.tv page, where the saved audio lives. */
  exportVods(vods) {
    api.tabs.create({ url: BACKUP_URL + vods.map((v) => `&vod=${encodeURIComponent(v.vod)}`).join('') });
    window.close();
  },
  async saveRest(v) {
    say('Asking Twitch…');
    const { text, bad } = await saveNow([String(v.vodId)]);
    say(text, bad);
  },
  async compress(vods) {
    const quality = settings.saveQuality === 'original' ? 'high' : settings.saveQuality;
    const yes = await confirmBox({
      title: 'Make the selected audio smaller?',
      text: `${amount(vods)}, stored at ${quality === 'small' ? '64' : '96'} kbps instead. What is already that small stays as it is. This can't be undone.`,
      button: 'Make smaller',
    });
    if (!yes) return;
    const before = vods.reduce((n, v) => n + v.bytes, 0);
    const reply = await change(
      'Making it smaller… This can take minutes: keep the menu open to see the result.',
      'compress',
      {
        vodKeys: vods.map((v) => v.vod),
        quality,
      },
    );
    if (!reply) return;
    const keys = new Set(vods.map((v) => v.vod));
    const freed = before - reply.vods.filter((v) => keys.has(v.vod)).reduce((n, v) => n + v.bytes, 0);
    say(freed > 0 ? `${size(freed)} freed.` : 'It was already as small as it gets.');
  },
};

const showRows = keyedList($('saved'), (item) => (item.channel ? groupRow(item, on) : vodRow(item, on)));
const showFilters = filterChips(
  $('savedFilters'),
  { all: 'All', pinned: 'Pinned', incomplete: 'Incomplete', watched: 'Watched', gone: 'Deleted on Twitch' },
  (key) => lookAt({ filter: key }),
);
const showChannels = keyedList($('savedChannels'), (c) =>
  el(
    'button',
    {
      type: 'button',
      class: 'chip',
      'data-act': 'channel',
      'aria-pressed': String(c.on),
      onclick: () => lookAt({ channel: c.on ? null : c.key }),
    },
    c.name,
    el('span', { class: 'count' }, ` ${c.count}`),
  ),
);

/** Changes what is listed, from its start. */
function lookAt(patch) {
  Object.assign(view, { most: PAGE }, patch);
  draw();
}

/** The message shown instead of the list: nothing read yet, no access, nothing saved, no match. Or null. */
function message(all, picked) {
  const p = (text) => el('p', { class: 'muted' }, text);
  if (!list) return [p('Loading…')];
  if (list.never)
    return [
      p("Saved audio is kept in twitch.tv's storage. Open any Twitch page once and it shows up here."),
      el('button', { type: 'button', onclick: () => change('Reading…', 'list') }, 'Read it now'),
    ];
  if (list.error) return [p(whyNot(list))];
  if (!all.length)
    return [
      p(
        settings.saveAudio
          ? 'Nothing saved yet. Open a VOD soon after the stream and its muted parts are saved automatically.'
          : 'Nothing saved.',
      ),
    ];
  return picked.length ? null : [p('No saved VOD here.')];
}

/** The rows to draw: the VODs, or the channels with the open ones' VODs (a channel alone starts open). */
function rowsOf(picked) {
  const grouped = view.order === 'channel';
  const item = (v) =>
    vodItem(v, about(), { ticked: ticked.has(v.vod), chosen: isWide() && v.vod === view.chosen, grouped });
  if (!grouped) return picked.slice(0, view.most).map(item);
  const groups = byChannel(picked);
  return groups.flatMap(({ channel, vods, bytes }) => {
    const open = openGroups.has(channel) !== (groups.length === 1) || !!$('savedFilter').value.trim();
    const facts = `${vods.length} VOD${vods.length === 1 ? '' : 's'} · ${size(bytes)}`;
    return [
      { key: `channel ${channel}`, channel, face: faceOf(channel, faces), facts, open },
      ...(open ? vods.map(item) : []),
    ];
  });
}

/** What was drawn last in the details: the same isn't drawn again. */
let drawnDetails = '';
/** Draws the chosen VOD's details, where they are open. */
function drawDetails() {
  const wide = isWide();
  const box = wide ? $('savedDetails') : sheet && sheet.box;
  if (!box) return;
  const v = savedVods().find((x) => x.vod === (wide ? view.chosen : sheet.key));
  const now = JSON.stringify([wide, v, v && about().played[v.vodId], [...gone], settings, faces]);
  if (now === drawnDetails && box.childElementCount) return;
  drawnDetails = now;
  box.replaceChildren(
    ...(v
      ? vodDetails(v, about(), on)
      : [el('p', { class: 'muted' }, wide ? 'Pick a VOD to see its details.' : 'No longer saved.')]),
  );
}

/** Draws the bars at the bottom. A VOD no longer listed is no longer ticked: nothing hidden gets deleted. */
function drawBars(picked) {
  const listed = new Set(picked.map((v) => v.vod));
  for (const key of [...ticked]) if (!listed.has(key)) ticked.delete(key);
  const chosen = picked.filter((v) => ticked.has(v.vod));
  $('selection').hidden = !chosen.length;
  $('selection').replaceChildren(
    ...(chosen.length ? selectionBar(chosen, on, { listed: picked.length, smaller }) : []),
  );
  const last = stored.pendingDelete.filter((x) => !x.going && !x.tries).pop();
  const shown = $('undoBar').dataset.id || '';
  if (shown === (last ? last.id : '')) return;
  $('undoBar').dataset.id = last ? last.id : '';
  $('undoBar').hidden = !last;
  $('undoBar').replaceChildren(...(last ? undoBar(last, undo) : []));
}

/** Keeps what was just deleted. */
async function undo(id) {
  const reply = await api.runtime.sendMessage({ vu: VU_DELETE_LATER, undo: id }).catch(() => null);
  if (!reply || !reply.undone) say('Too late: it is already deleted.', true);
}

/** The VODs that match the search and the filters, in order. */
const pickedNow = () =>
  pickVods(
    savedVods(),
    { text: $('savedFilter').value, filter: view.filter, order: view.order, channel: view.channel },
    about(),
  );

/** Puts the filters under the search field, or in the side column when there is one. */
function placeFilters() {
  if (isWide()) $('savedChannels').before($('savedFilters'));
  else $('savedTools').after($('savedFilters'));
}

/** Draws the whole tab from what was read. */
const draw = onceAFrame(() => {
  const all = savedVods();
  byKey = new Map(all.map((v) => [v.vod, v]));
  if (view.channel && !all.some((v) => v.channel === view.channel)) view.channel = null;
  const picked = pickedNow();
  $('savedCount').textContent = all.length ? String(all.length) : '';
  $('storage').replaceChildren(
    ...(all.length ? storageBar(Object.assign({}, list, { vods: all }), Number(settings.maxStorageMB) * 1e6) : []),
  );
  $('savedTools').hidden = !all.length;
  $('savedFilters').hidden = !all.length;
  $('deleteAll').hidden = !all.length;
  showFilters(filterCounts(all, about()), view.filter);
  showChannels(
    isWide()
      ? byChannel(all).map((g) => ({
          key: g.channel,
          name: faceOf(g.channel, faces).name,
          count: g.vods.length,
          on: g.channel === view.channel,
        }))
      : [],
  );
  const instead = message(all, picked);
  $('savedMessage').hidden = !instead;
  $('savedMessage').replaceChildren(...(instead || []));
  showRows(rowsOf(picked));
  const more = view.order === 'channel' ? 0 : picked.length - view.most;
  $('showMore').hidden = more <= 0;
  $('showMore').textContent = `Show ${Math.min(PAGE, more)} more`;
  drawBars(picked);
  drawDetails();
});

/** Reads the settings and the extension's copy of the list. */
async function readStored() {
  [settings, stored] = await Promise.all([api.storage.sync.get(SETTINGS), api.storage.local.get(STORED)]);
  if (stored.savedCache) list = Object.assign({ cached: true }, stored.savedCache);
}

/** Shows the copy kept, then a fresher list from a Twitch tab that's already open (never opens one). */
async function loadSavedList() {
  await readStored();
  draw();
  const live = await askBackground('list', null, false);
  if (live && Array.isArray(live.vods)) list = live;
  else if (!stored.savedCache) list = live && live.noAccess ? live : { never: true };
  draw();
  const vods = (list && list.vods) || [];
  await Promise.all([
    channelFaces(vods).then((found) => {
      faces = found;
      draw();
    }),
    deletedOnTwitch(vods).then((missing) => {
      if (missing) gone = missing;
      draw();
    }),
  ]);
}

canEncodeAac().then((can) => {
  smaller = can;
});
try {
  view.order = localStorage.getItem(ORDER_KEY) || DEFAULT_ORDER;
} catch (e) {}
$('savedOrder').value = view.order;
if (!$('savedOrder').value) $('savedOrder').value = view.order = DEFAULT_ORDER;
$('savedOrder').addEventListener('change', (e) => {
  lookAt({ order: e.target.value });
  try {
    localStorage.setItem(ORDER_KEY, view.order);
  } catch (err) {}
});
$('savedFilter').addEventListener('input', () => lookAt({}));
$('showMore').addEventListener('click', () => {
  view.most += PAGE;
  draw();
});
$('deleteAll').addEventListener('click', async () => {
  const vods = savedVods();
  const pinned = vods.filter((v) => v.pinned).length;
  const yes = await confirmBox({
    title: 'Delete all saved audio?',
    text: `${amount(vods)}.${pinned ? ` This includes ${pinned} pinned.` : ''} If Twitch has already deleted the original sound, those VODs will be muted again.`,
    button: 'Delete all',
  });
  if (yes) on.remove(vods);
});
$('backup').addEventListener('click', () => {
  api.tabs.create({ url: BACKUP_URL });
  window.close();
});
placeFilters();
matchMedia('(min-width: 900px)').addEventListener('change', () => {
  placeFilters();
  draw();
});

/** Saved audio is read when its tab is first shown. */
let loaded = false;
/** Reads it, the first time. */
const start = () => {
  if (loaded) return;
  loaded = true;
  loadSavedList();
};
document.addEventListener('vu-tab', (e) => {
  if (e.detail === 'saved') start();
});
if (!$('panel-saved').hidden) start();
api.storage.onChanged.addListener(async (changes) => {
  if (!loaded || !Object.keys(changes).some((k) => k in SETTINGS || k in STORED)) return;
  const before = list;
  await readStored();
  if (!changes.savedCache) list = before;
  draw();
});
/** After a settings change: only if it's already loaded. */
export const reloadSaved = () => (loaded ? loadSavedList() : Promise.resolve());
