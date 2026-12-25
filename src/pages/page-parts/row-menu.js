// Menu: the "⋯" button of a row, and the actions it opens.
import { h as el } from '../../common/dom.js';

/** Closes the open menu, if any. */
let closeOpen = () => {};

/** Puts the menu under its button, or above it when there is no room below. */
function place(menu, button) {
  const b = button.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const below = b.bottom + 4 + m.height <= window.innerHeight - 4;
  menu.style.top = `${Math.max(4, below ? b.bottom + 4 : b.top - m.height - 4)}px`;
  menu.style.left = `${Math.max(4, b.right - m.width)}px`;
}

/**
 * Opens the menu of `button`. An entry is { label, run, danger? } or
 * { label, href }. Arrows move, Escape and a click elsewhere close, and so
 * does scrolling, once the button has really moved.
 */
function open(button, entries) {
  closeOpen();
  const items = entries.filter(Boolean).map((x) =>
    x.href
      ? el(
          'a',
          { role: 'menuitem', tabindex: '-1', href: x.href, target: '_blank', rel: 'noopener', onclick: () => close() },
          x.label,
        )
      : el(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            tabindex: '-1',
            class: x.danger ? 'danger' : null,
            onclick: () => {
              close(true);
              x.run();
            },
          },
          x.label,
        ),
  );
  const menu = el('div', { class: 'row-menu', role: 'menu', 'aria-label': button.getAttribute('aria-label') }, items);
  const outside = (e) => {
    if (!menu.contains(e.target) && !button.contains(e.target)) close();
  };
  const top = button.getBoundingClientRect().top;
  const scrolled = () => {
    if (Math.abs(button.getBoundingClientRect().top - top) > 4) close();
  };
  const close = (focus) => {
    closeOpen = () => {};
    menu.remove();
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('scroll', scrolled, true);
    if (focus && button.isConnected) button.focus();
  };
  menu.addEventListener('keydown', (e) => {
    const i = items.indexOf(document.activeElement);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1 + items.length, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      items[to % items.length].focus();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  });
  document.body.append(menu);
  place(menu, button);
  button.setAttribute('aria-expanded', 'true');
  closeOpen = close;
  items[0].focus({ preventScroll: true });
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('scroll', scrolled, true);
}

/** A "⋯" button called `label`; `entries()` gives its actions when it is opened. */
export function menuButton(label, entries) {
  const button = el(
    'button',
    {
      type: 'button',
      class: 'icon more',
      'data-act': 'more',
      'aria-label': label,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onclick: () => (button.getAttribute('aria-expanded') === 'true' ? closeOpen(true) : open(button, entries())),
    },
    '⋯',
  );
  return button;
}
