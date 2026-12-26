// Background: opens the extension's menu for the counter's Settings button
// (ui/counter-panel.js), on the tab it asks for.
import { api, session } from './background-state.js';

/** The menu's tabs (pages/menu/menu.html), the first one when the name is unknown. */
const MENU_TABS = ['settings', 'auto', 'saved', 'help'];

/** When the menu was last opened: any script on twitch.tv can ask, so at most once a second. */
let lastOpened = 0;

/**
 * Opens the menu on `tab`, as the toolbar button's popup where the browser
 * allows it. Firefox opens a popup only for a click the extension itself
 * handled, and Chrome refuses when the window isn't focused: the menu then
 * opens in a new tab next to the Twitch one. The popup reads the tab to
 * show from session storage ("menuTab"), the tab from its address (?tab=).
 */
export async function openMenu(tab, sender) {
  if (Date.now() - lastOpened < 1000) return;
  lastOpened = Date.now();
  const name = MENU_TABS.includes(tab) ? tab : MENU_TABS[0];
  const from = sender && sender.tab;
  await session.set({ menuTab: name });
  try {
    await api.action.openPopup(from ? { windowId: from.windowId } : undefined);
    return;
  } catch (e) {
    await session.remove('menuTab');
  }
  const url = api.runtime.getURL(`pages/menu/menu.html?tab=${name}`);
  await api.tabs.create(from ? { url, windowId: from.windowId, index: from.index + 1 } : { url });
}
