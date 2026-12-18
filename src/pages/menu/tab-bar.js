// Popup: the tab bar.
import { $ } from '../page-parts/background-request.js';

/**
 * Shows a tab. The last one is remembered (a per-viewer convenience: fine to
 * lose, so blocked storage is ignored).
 */
function showTab(name) {
  for (const b of document.querySelectorAll('nav [role=tab]')) {
    const on = b.dataset.tab === name;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    $('panel-' + b.dataset.tab).hidden = !on;
  }
  try {
    localStorage.setItem('vu-tab', name);
  } catch (e) {}
  document.dispatchEvent(new CustomEvent('vu-tab', { detail: name }));
}
document.querySelectorAll('nav [role=tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
document.querySelector('nav').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  const tabs = [...document.querySelectorAll('nav [role=tab]')];
  const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  showTab(next.dataset.tab);
  next.focus();
});
$('statusDot').addEventListener('click', () => showTab('help'));
let firstTab = 'settings';
// Storage blocked
try {
  firstTab = localStorage.getItem('vu-tab') || 'settings';
} catch (e) {}
showTab(document.getElementById('panel-' + firstTab) ? firstTab : 'settings');
