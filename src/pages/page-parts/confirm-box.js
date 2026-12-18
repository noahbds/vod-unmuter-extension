// Menu and Dev page: "are you sure?", drawn in the page. The browser's own
// confirm() is wider than the menu, which cuts off its text and buttons.
import { h as el } from '../../common/dom.js';

/**
 * Resolves to true (the button) or false (Cancel, Escape, a click outside).
 * Cancel has the focus: Enter alone deletes nothing.
 */
export function confirmBox({ title, text, button }) {
  return new Promise((resolve) => {
    const cancel = el('button', { type: 'button', onclick: () => box.close() }, 'Cancel');
    const ok = el('button', { type: 'button', class: 'danger-fill', onclick: () => box.close('ok') }, button);
    const box = el(
      'dialog',
      { class: 'confirm', 'aria-labelledby': 'confirmTitle', 'aria-describedby': 'confirmText' },
      el(
        'div',
        { class: 'confirm-body' },
        el('b', { id: 'confirmTitle' }, title),
        el('p', { id: 'confirmText' }, text),
        el('div', { class: 'confirm-actions' }, cancel, ok),
      ),
    );
    box.addEventListener('click', (e) => {
      if (e.target === box) box.close();
    });
    box.addEventListener('close', () => {
      box.remove();
      resolve(box.returnValue === 'ok');
    });
    document.body.append(box);
    box.showModal();
    cancel.focus();
  });
}
