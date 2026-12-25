// Menu, Saved tab: a saved VOD's row, its actions, and its details.
import { h as el } from '../../../common/dom.js';
import { avatar } from '../../page-parts/avatar.js';
import { menuButton } from '../../page-parts/row-menu.js';
import { faceOf } from './channel-faces.js';
import { devLines } from './dev-lines.js';
import { coverage, deletedOn, isGone, size, watchedPercent } from './saved-model.js';

/** "Dec 12", with the year when it isn't this one. */
const day = (t) =>
  t
    ? new Date(t).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
      })
    : '?';
/** The VOD's address, or null when Twitch deleted it. */
const urlOf = (v, about) =>
  v.vodId && !isGone(v, about) ? `https://www.twitch.tv/videos/${encodeURIComponent(v.vodId)}` : null;
/** What a VOD is called. */
const nameOf = (v) => v.title || `${v.channel || 'Unknown channel'}, ${day(v.streamedAt)}`;

/**
 * What a row shows, as plain data (keyed-list.js). `ticked`, `chosen`: its
 * state in the list; `grouped`: under its channel's heading, which says whose
 * it is. A VOD saved whole says so among the facts; the bar is only for one
 * with parts that can still be saved.
 */
export function vodItem(v, about, { ticked, chosen, grouped }) {
  const c = coverage(v);
  const whole = c.saved === c.total;
  const face = faceOf(v.channel, about.faces);
  return {
    key: v.vod,
    name: nameOf(v),
    url: urlOf(v, about),
    face: grouped ? null : face,
    facts: [
      !grouped && face.name,
      day(v.streamedAt),
      size(v.bytes),
      whole && (v.muted ? 'All saved' : c.text),
      v.pinned && 'Pinned',
      isGone(v, about) && 'Deleted on Twitch',
    ]
      .filter(Boolean)
      .join(' · '),
    text: whole ? '' : c.text,
    dev: about.dev ? devLines(v) : null,
    bar: c.left ? shares(c) : null,
    ticked,
    chosen,
  };
}

/** Coverage in percent: [saved, not saved yet, lost]. */
const shares = (c) => [c.saved, c.left, c.lost].map((n) => (c.total ? Math.round((n / c.total) * 1000) / 10 : 0));

/** The bar of a VOD's muted parts: saved, not saved yet, lost. */
const coverageBar = ([saved, left, lost]) =>
  el(
    'div',
    { class: 'cover', 'aria-hidden': 'true' },
    el('i', { class: 'saved', style: `width:${saved}%` }),
    el('i', { class: 'left', style: `width:${left}%` }),
    el('i', { class: 'lost', style: `width:${lost}%` }),
  );

/** What can be done with a VOD. `on`: the tab's actions. */
function vodActions(v, about, on) {
  const url = urlOf(v, about);
  const c = coverage(v);
  return [
    url && c.left ? { label: 'Save the rest', run: () => on.saveRest(v) } : null,
    url ? { label: 'Open on Twitch', href: url } : null,
    { label: v.pinned ? 'Unpin' : 'Pin', run: () => on.pin([v], !v.pinned) },
    { label: 'Export…', run: () => on.exportVods([v]) },
    { label: 'Delete', danger: true, run: () => on.remove([v]) },
  ].filter(Boolean);
}

/** A saved VOD's row (`item`: vodItem). `on.vod(key)` gives the VOD, `on.about()` what is known besides. */
export function vodRow(item, on) {
  const row = el(
    'div',
    { class: `item pick${item.chosen ? ' chosen' : ''}` },
    el('input', {
      type: 'checkbox',
      class: 'tick',
      'data-act': 'tick',
      checked: item.ticked ? '' : null,
      'aria-label': `Select ${item.name}`,
      onchange: (e) => on.tick(item.key, e.target.checked),
    }),
    item.face ? avatar(item.face) : null,
    el(
      'div',
      { class: 'grow' },
      item.url
        ? el('a', { class: 'title', href: item.url, target: '_blank', rel: 'noopener', 'data-act': 'open' }, item.name)
        : el('div', { class: 'title' }, item.name),
      el('small', null, item.facts),
      item.bar ? coverageBar(item.bar) : null,
      item.text ? el('small', null, item.text) : null,
      item.dev ? el('small', { class: 'dev', title: item.dev.detail }, item.dev.text) : null,
    ),
    menuButton(`Actions for ${item.name}`, () => [
      { label: 'Details…', run: () => on.details(item.key) },
      ...vodActions(on.vod(item.key), on.about(), on),
    ]),
  );
  row.addEventListener('click', (e) => {
    if (!e.target.closest('button, a, input')) on.choose(item.key);
  });
  return row;
}

/** A channel's heading in the list by channel; a click opens or closes it. */
export const groupRow = (item, on) =>
  el(
    'button',
    {
      type: 'button',
      class: 'group',
      'data-act': 'group',
      'aria-expanded': String(item.open),
      onclick: () => on.group(item.channel),
    },
    avatar(item.face),
    el('b', null, item.face.name),
    el('small', null, item.facts),
  );

/** A VOD's details. */
export function vodDetails(v, about, on) {
  const c = coverage(v);
  const watched = watchedPercent(v, about);
  const gone = deletedOn(v, about);
  const facts = [
    ['Channel', faceOf(v.channel, about.faces).name],
    ['Streamed', day(v.streamedAt)],
    ['Saved', day(v.savedAt)],
    ['Size', size(v.bytes)],
    [
      'Deleted',
      v.pinned ? 'Never: pinned' : gone ? `On ${day(gone)}, or when storage is full` : 'Only when storage is full',
    ],
    watched === null ? null : ['Watched', `${watched}%`],
    isGone(v, about) ? ['On Twitch', 'Deleted'] : null,
  ].filter(Boolean);
  return [
    el('h3', null, nameOf(v)),
    coverageBar(shares(c)),
    el('p', { class: 'muted' }, c.text),
    el(
      'dl',
      null,
      facts.map(([k, x]) => [el('dt', null, k), el('dd', null, x)]),
    ),
    el(
      'div',
      { class: 'detail-actions' },
      vodActions(v, about, on).map((a) =>
        a.href
          ? el('a', { class: 'button', href: a.href, target: '_blank', rel: 'noopener' }, a.label)
          : el('button', { type: 'button', class: a.danger ? 'danger' : null, onclick: a.run }, a.label),
      ),
    ),
  ];
}
