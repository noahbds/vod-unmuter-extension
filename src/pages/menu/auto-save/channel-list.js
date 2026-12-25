// Menu, Auto-save tab: a channel's row, its actions, and its details.
import { h as el } from '../../../common/dom.js';
import { timeAgo } from '../../../common/format.js';
import { avatar } from '../../page-parts/avatar.js';
import { menuButton } from '../../page-parts/row-menu.js';
import { vodsByChannel, vodStatus } from './channel-model.js';
import { addChannel, keepFor, leaveOut, pause, removeChannel, saveNow } from './channel-actions.js';

/** How many of a channel's VODs its details list. */
const VODS_SHOWN = 8;
/** "Keep for", as in Settings. */
const KEEP = [
  [7, '7 days'],
  [30, '30 days'],
  [60, '60 days'],
  [180, '6 months'],
  [0, 'Always'],
];
/** What the "⋯" of a channel offers. `on`: { details(login), say({ text, bad }), act(run) }. */
function channelMenu(r, on) {
  const twitch = { label: 'Open on Twitch', href: `https://www.twitch.tv/${r.login}/videos` };
  if (r.kind === 'leftOut')
    return [{ label: 'Auto-save again', run: () => on.act(() => leaveOut(r.login, false)) }, twitch];
  return [
    { label: 'Details…', run: () => on.details(r.login) },
    r.failed.length && { label: 'Try again', run: async () => on.say(await saveNow(r.failed)) },
    { label: r.kind === 'paused' ? 'Resume' : 'Pause', run: () => on.act(() => pause(r.login, r.kind !== 'paused')) },
    twitch,
    r.followed
      ? { label: 'Leave out', danger: true, run: () => on.act(() => leaveOut(r.login, true)) }
      : { label: 'Remove', danger: true, run: () => on.act(() => removeChannel(r.login)) },
  ];
}

/** A channel's row (`r`: channel-model.js rowOf, with `chosen`: its details are shown). */
export function channelRow(r, on) {
  const row = el(
    'div',
    { class: `item pick${r.chosen ? ' chosen' : ''}` },
    avatar(r),
    el(
      'div',
      { class: 'grow' },
      el(
        'div',
        { class: 'title' },
        r.name,
        r.live ? el('span', { class: 'live' }, 'LIVE') : null,
        r.followed && r.kind !== 'leftOut' ? el('small', { class: 'tag' }, 'Followed') : null,
      ),
      el('small', { class: r.tone ? `status-${r.tone}` : null }, r.text),
      r.fast && r.kind !== 'leftOut' ? el('small', null, 'Sound goes fast here: saved first') : null,
    ),
    menuButton(`Actions for ${r.name}`, () => channelMenu(r, on)),
  );
  row.addEventListener('click', (e) => {
    if (!e.target.closest('button, a')) on.choose(r.login);
  });
  return row;
}

/** One of a channel's VODs, in its details, with "Save again" or "Try again" when that can help. */
function vodLine(v, on) {
  const { text, tone } = vodStatus(v);
  const again = v.running
    ? null
    : v.skip
      ? 'Save again'
      : v.error || v.limitReached || (v.saved || 0) < (v.restorable || 0)
        ? 'Try again'
        : null;
  return el(
    'div',
    { class: 'item' },
    el(
      'div',
      { class: 'grow' },
      el(
        'a',
        {
          class: 'title',
          href: `https://www.twitch.tv/videos/${encodeURIComponent(v.id)}`,
          target: '_blank',
          rel: 'noopener',
        },
        v.title || `VOD ${v.id}`,
      ),
      el('small', null, v.live ? 'Live now' : timeAgo(v.endedAt || new Date(v.createdAt).getTime())),
      el('small', { class: tone ? `status-${tone}` : null }, text),
    ),
    again ? el('button', { type: 'button', onclick: async () => on.say(await saveNow([v.id])) }, again) : null,
  );
}

/** A channel's details: pause, how long its audio is kept, its recent VODs. */
export function channelDetails(r, { settings, state }, on) {
  const rule = (settings.channelRules || {})[r.login] || {};
  const usual = Number(settings.keepDays) || 0;
  const name = (days) => (KEEP.find(([d]) => d === days) || [0, `${days} days`])[1].toLowerCase();
  const keep = el(
    'select',
    {
      id: 'keepRule',
      onchange: () =>
        on.act(async () => {
          const days = keep.value === '' ? undefined : Number(keep.value);
          if (!(await keepFor(r.login, days, usual)))
            keep.value = rule.keepDays === undefined ? '' : String(rule.keepDays);
        }),
    },
    el('option', { value: '' }, `Default (${name(usual)})`),
    KEEP.map(([days, label]) => el('option', { value: String(days) }, label)),
  );
  keep.value = rule.keepDays === undefined ? '' : String(rule.keepDays);
  const vods = vodsByChannel(state.vods).get(r.login) || [];
  const listed = r.kind !== 'leftOut';
  return [
    el('h3', null, r.name),
    el('p', { class: 'muted' }, r.text),
    listed
      ? el(
          'label',
          { class: 'row' },
          el(
            'span',
            null,
            el('strong', null, 'Auto-save this channel'),
            el('small', null, 'Off: paused, what is saved stays'),
          ),
          el('input', {
            type: 'checkbox',
            checked: r.kind === 'paused' ? null : '',
            onchange: (e) => on.act(() => pause(r.login, !e.target.checked)),
          }),
        )
      : el('button', { type: 'button', onclick: () => on.act(() => leaveOut(r.login, false)) }, 'Auto-save again'),
    el('div', { class: 'row' }, el('label', { for: 'keepRule' }, el('strong', null, 'Keep its audio for')), keep),
    el('h2', null, 'Recent VODs'),
    vods.length
      ? el(
          'div',
          { class: 'list' },
          vods.slice(0, VODS_SHOWN).map((v) => vodLine(v, on)),
        )
      : el('p', { class: 'muted' }, 'No VOD in the last 7 days.'),
  ];
}

/** Suggested channels: those you saved VODs of, but don't auto-save. */
export function suggestions(savedVods, rows) {
  const known = new Set(rows.map((r) => r.login));
  const counts = new Map();
  for (const v of savedVods)
    if (v.channel && !known.has(v.channel)) counts.set(v.channel, (counts.get(v.channel) || 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([login]) => login);
}
/** The suggestions' buttons. */
export const suggestionChips = (logins) => [
  el('small', null, 'You watched VODs of: '),
  ...logins.map((c) =>
    el(
      'button',
      { type: 'button', class: 'chip', title: `Auto-save ${c}'s next VODs`, onclick: () => addChannel(c) },
      `+ ${c}`,
    ),
  ),
];
