// Menu, Saved tab: the bars at the bottom, for the ticked VODs and to undo a
// deletion.
import { h as el } from '../../../common/dom.js';
import { size, bytesOf } from './saved-model.js';

/**
 * The ticked VODs' actions (`on`: the tab's; `listed`: how many VODs the list
 * has; `smaller`: whether this browser can compress).
 */
export function selectionBar(vods, on, { listed, smaller }) {
  const allPinned = vods.every((v) => v.pinned);
  const button = (label, run, cls) => el('button', { type: 'button', class: cls || null, onclick: run }, label);
  return [
    el(
      'span',
      { class: 'line' },
      el('b', null, `${vods.length} selected · ${size(bytesOf(vods))}`),
      vods.length < listed ? button(`Select all ${listed}`, () => on.tickAll(), 'link') : null,
      button('Clear', () => on.clear(), 'link'),
    ),
    el(
      'span',
      { class: 'buttons' },
      button(allPinned ? 'Unpin' : 'Pin', () => on.pin(vods, !allPinned)),
      button('Export…', () => on.exportVods(vods)),
      smaller ? button('Make smaller', () => on.compress(vods)) : null,
      button('Delete', () => on.remove(vods), 'danger'),
    ),
  ];
}

/** "2 VODs deleted", with Undo. `last`: the latest deletion waiting (background/delete-later.js). */
export const undoBar = (last, undo) => [
  el('span', null, `${last.vodKeys.length === 1 ? 'Audio' : `Audio of ${last.vodKeys.length} VODs`} deleted.`),
  el('button', { type: 'button', onclick: () => undo(last.id) }, 'Undo'),
];
