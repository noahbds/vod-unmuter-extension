// Menu: the row of filters above a list, each with how many it takes.
import { h as el } from '../../common/dom.js';
import { keyedList } from './keyed-list.js';

/**
 * Returns `show(counts, chosen)`. `names`: filter -> its label. One that
 * takes nothing is left out, unless it is chosen or the first.
 */
export function filterChips(box, names, onChoose) {
  const show = keyedList(box, (c) =>
    el(
      'button',
      {
        type: 'button',
        class: 'chip',
        'data-act': 'filter',
        'data-filter': c.key,
        'aria-pressed': String(c.on),
        onclick: () => onChoose(c.key),
      },
      c.label,
      el('span', { class: 'count' }, ` ${c.count}`),
    ),
  );
  return (counts, chosen) =>
    show(
      Object.entries(names)
        .filter(([key], i) => i === 0 || counts[key] || key === chosen)
        .map(([key, label]) => ({ key, label, count: counts[key] || 0, on: key === chosen })),
    );
}
