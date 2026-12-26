// Menu: a panel over the page, for the details that have no room in the popup.
import { h as el } from '../../common/dom.js';

/** Shows `content` (elements) under `title`. Returns the function that closes it. */
export function openSheet(title, content) {
  const box = el(
    'dialog',
    { class: 'confirm sheet', 'aria-label': title },
    el(
      'div',
      { class: 'confirm-body' },
      content,
      el('div', { class: 'confirm-actions' }, el('button', { type: 'button', onclick: () => box.close() }, 'Close')),
    ),
  );
  box.addEventListener('click', (e) => {
    if (e.target === box) box.close();
  });
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
  return () => box.close();
}

/** Whether the menu is open as a full page with room for a details column. */
export const isWide = () =>
  document.documentElement.classList.contains('vu-in-tab') &&
  matchMedia('(min-width: 900px) and (pointer: fine)').matches;
