// Popup: the tab bar.
import { $, api } from '../page-parts/background-request.js';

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
/** The same menu as a full page, on the tab shown now: room for the lists and their details. */
$('openPage').addEventListener('click', () => {
  const tab = document.querySelector('nav [aria-selected="true"]').dataset.tab;
  api.tabs.create({ url: api.runtime.getURL(`pages/menu/menu.html?tab=${tab}`) });
  window.close();
});
$('statusDot').addEventListener('click', () => showTab('help'));
/**
 * The tab the counter's Settings button asked for (background/open-menu.js),
 * shown once: as a popup, it's in session storage; in a tab, in the address.
 */
async function showAskedTab() {
  const store = api.storage.session || api.storage.local;
  const { menuTab } = await store.get('menuTab').catch(() => ({}));
  if (!menuTab) return;
  await store.remove('menuTab').catch(() => {});
  if ($('panel-' + menuTab)) showTab(menuTab);
}
const inTab = new URLSearchParams(location.search).get('tab');
document.documentElement.classList.toggle('vu-in-tab', !!inTab);
let firstTab = inTab || 'settings';
// Storage blocked
try {
  if (!inTab) firstTab = localStorage.getItem('vu-tab') || 'settings';
} catch (e) {}
showTab(document.getElementById('panel-' + firstTab) ? firstTab : 'settings');
showAskedTab();
