// Menu: the Auto-save tab. Reads the settings and auto-save's state, and
// draws its parts (auto-save/) again when they change, once per frame.
import { h as el } from '../../common/dom.js';
import { $, api } from '../page-parts/background-request.js';
import { bindChannelForm, parseChannelLogin } from '../page-parts/channel-input.js';
import { filterChips } from '../page-parts/filter-chips.js';
import { keyedList, onceAFrame } from '../page-parts/keyed-list.js';
import { isWide, openSheet } from '../page-parts/sheet.js';
import { timeAgo } from '../../common/format.js';
import { followedTaken } from '../../common/settings-defaults.js';
import { channelRows, filterCounts, groupProblems, pickRows } from './auto-save/channel-model.js';
import { channelDetails, channelRow, suggestionChips, suggestions } from './auto-save/channel-list.js';
import { saveNow } from './auto-save/channel-actions.js';
import { activityItems, activityRow } from './auto-save/activity.js';
import { startStatusCard } from './auto-save/status-card.js';

const SETTINGS = { autoChannels: [], autoFollowed: false, leftOut: [], channelRules: {}, keepDays: 60 };
const STORED = {
  autoState: { vods: {}, channels: {} },
  followedChannels: null,
  savedCache: null,
  autoHistory: [],
};
/** What was read last. */
let settings = SETTINGS,
  stored = STORED,
  rows = [];
/** What is shown: the filter, whether every channel is, and the channel whose details are open. */
const view = { filter: 'all', showAll: false, chosen: null };
/** The open details panel's channel, when the page has no room for the column. */
let sheet = null;

/** A VOD's id when the text is a link to one, else null. */
const vodLink = (text) => (/twitch\.tv\/(?:videos|[^/\s]+\/v(?:ideo)?)\/(\d+)/i.exec(text) || [])[1] || null;
/** Says what came of an action, under the search field. */
function say({ text, bad }) {
  $('autoSaid').hidden = !!bad || !text;
  $('channelError').hidden = !bad;
  $(bad ? 'channelError' : 'autoSaid').textContent = text;
}

const on = {
  say,
  /** Runs an action, and says when the browser can't store the change (synced settings hold little). */
  async act(run) {
    try {
      await run();
    } catch (e) {
      say({ text: "The browser couldn't store this: too many channels have settings of their own.", bad: true });
      drawnDetails = '';
      draw();
    }
  },
  /** A click on a row: its details, where there is a column for them. */
  choose(login) {
    if (!isWide()) return;
    view.chosen = login;
    draw();
  },
  /** "Details…": in the column, or over the page. */
  details(login) {
    if (isWide()) {
      on.choose(login);
      return;
    }
    const box = el('div');
    sheet = { login, box };
    drawDetails();
    openSheet('Channel details', box);
  },
};
const showRows = keyedList($('channels'), (r) => channelRow(r, on));
const showActivity = keyedList($('activity'), activityRow);
const showProblems = keyedList($('problems'), (p) =>
  el(
    'div',
    { class: 'alert' },
    el('span', null, el('b', null, p.name), el('small', null, p.text)),
    el(
      'button',
      {
        type: 'button',
        'data-act': 'fix',
        onclick: async (e) => {
          e.target.disabled = true;
          if (p.failed.length) say(await saveNow(p.failed));
          else $('checkNow').click();
          e.target.disabled = false;
        },
      },
      'Try again',
    ),
  ),
);
const showFilters = filterChips(
  $('autoFilters'),
  { all: 'All', live: 'Live', problem: 'Problems', paused: 'Paused', leftOut: 'Left out' },
  (key) => {
    view.filter = key;
    draw();
  },
);

/** What was drawn last in the details, so the same isn't drawn again (a list open in it would close). */
let drawnDetails = '';
/** Draws the chosen channel's details, where they are open. */
function drawDetails() {
  const wide = isWide();
  const login = wide ? view.chosen : sheet && sheet.login;
  const box = wide ? $('autoDetails') : sheet && sheet.box;
  if (!box) return;
  const r = rows.find((x) => x.login === login);
  const vods = Object.entries(stored.autoState.vods || {}).filter(([, v]) => v.channel === login);
  const now = JSON.stringify([wide, r, vods, settings.keepDays, settings.channelRules]);
  if (now === drawnDetails && box.childElementCount) return;
  drawnDetails = now;
  box.replaceChildren(
    ...(r
      ? channelDetails(r, { settings, state: stored.autoState }, on).filter(Boolean)
      : [el('p', { class: 'muted' }, wide ? 'Pick a channel to see its VODs and options.' : 'No longer in the list.')]),
  );
}

/** "Channels I follow": how many, and when the list was read. */
function followedNote() {
  const f = stored.followedChannels;
  if (!settings.autoFollowed) return '';
  if (!f || !f.at) return 'Not read yet';
  const n = followedTaken(settings, f.logins).length;
  if (f.error) return `${n} channels · last read failed: ${f.error}`;
  return `${n} channels${f.partial ? ' (the 100 most recent: open a Twitch tab to read the rest)' : ''} · read ${timeAgo(f.at)}`;
}

/** The problems to show at the top: the channels', and the followed list's. */
function problems() {
  const list = groupProblems(rows).slice(0, 3);
  const f = stored.followedChannels;
  if (settings.autoFollowed && f && f.error)
    list.push({ key: '*followed', name: 'Channels you follow', text: `Could not be read: ${f.error}`, failed: [] });
  return list;
}

/** Draws the whole tab from what was read. */
const draw = onceAFrame(() => {
  const text = $('channelInput').value;
  const link = vodLink(text);
  const login = text.trim() ? parseChannelLogin(text) : null;
  const counts = filterCounts(rows);
  const picked = pickRows(rows, {
    filter: view.filter,
    text: link ? '' : /[/.]/.test(text) && login ? login : text,
    showAll: view.showAll,
  });
  $('addButton').textContent = link ? 'Save VOD' : 'Add';
  showFilters(counts, view.filter);
  $('autoFilters').hidden = !rows.length;
  showProblems(problems());
  showRows(picked.rows.map((r) => Object.assign({ chosen: isWide() && r.login === view.chosen }, r)));
  $('showAll').hidden = !picked.more;
  $('showAll').textContent = `Show ${picked.more} more channel${picked.more === 1 ? '' : 's'}`;
  $('noChannels').hidden = !rows.length || picked.rows.length > 0 || picked.more > 0;
  $('noChannels').textContent = text.trim() ? 'Not in your list. Press Add to auto-save it.' : 'No channel here.';
  const saved = (stored.savedCache || {}).vods || [];
  const chips = text.trim() ? [] : suggestions(saved, rows);
  $('suggest').hidden = !chips.length;
  $('suggest').replaceChildren(...(chips.length ? suggestionChips(chips) : []));
  $('followedNote').textContent = followedNote();
  $('activityBox').hidden = !stored.autoHistory.length;
  if ($('activityBox').open) showActivity(activityItems(stored.autoHistory));
  drawDetails();
});

/** Reads everything again, then draws. */
async function load() {
  [settings, stored] = await Promise.all([api.storage.sync.get(SETTINGS), api.storage.local.get(STORED)]);
  const f = stored.followedChannels;
  rows = channelRows({ settings, followed: (f && f.logins) || [], state: stored.autoState });
  draw();
}

const drawCard = startStatusCard(() => ({
  state: stored.autoState,
  count: rows.filter((r) => !['paused', 'leftOut'].includes(r.kind)).length,
}));

// A VOD's link: saved, not added as a channel.
$('addChannel').addEventListener('submit', async (e) => {
  const id = vodLink($('channelInput').value);
  if (!id) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  $('addButton').disabled = true;
  say({ text: 'Asking Twitch…' });
  const said = await saveNow([id]);
  $('addButton').disabled = false;
  if (!said.bad) $('channelInput').value = '';
  say(said);
  draw();
});
bindChannelForm({
  api,
  form: $('addChannel'),
  input: $('channelInput'),
  error: $('channelError'),
  onAdded: (login) => say({ text: `${login} is auto-saved from now on.` }),
});
$('channelInput').addEventListener('input', () => {
  say({ text: '' });
  draw();
});
$('showAll').addEventListener('click', () => {
  view.showAll = true;
  draw();
});
$('activityBox').addEventListener('toggle', draw);
matchMedia('(min-width: 900px)').addEventListener('change', draw);

/** The tab is read when it is first shown, then kept up to date. */
let loaded = false;
/** Reads it, and draws the card. */
const start = () => {
  loaded = true;
  load().then(drawCard);
};
document.addEventListener('vu-tab', (e) => {
  if (e.detail === 'auto') start();
});
if (!$('panel-auto').hidden) start();
api.storage.onChanged.addListener((changes) => {
  if (loaded && Object.keys(changes).some((k) => k in SETTINGS || k in STORED))
    load().then(() => (changes.autoState || changes.autoChannels || changes.autoFollowed) && drawCard());
});
