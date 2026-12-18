// Bundle entry: dist/*/ui.js. Runs in the page's MAIN world. Adds the
// unmute counter next to the player's settings button, recolors the seek bar
// (green = audio restored, red = still muted), shows details when hovering a
// part of the seek bar, lets you click a part in the panel to jump to it, and
// can skip parts that stay muted.
//
// build.mjs wraps the bundle in a guard (`__vodUnmuterUI`), so it runs once
// per page.
import './twitch-page.js';
import './ui-styles.js';
import './speaker-icon.js';
import './ui-state.js';
import { isBackupPage, renderBackupPage } from './full-pages/backup-page.js';
import { isWorkPage, renderWorkPage } from './full-pages/work-page.js';
import { buildDiag } from './diagnostics.js';
import './explanations.js';
import './counter-panel.js';
import './skip-muted.js';
import { startUiLoop } from './seekbar.js';
import { startWatchLog } from './watch-log.js';

if (isBackupPage()) {
  const start = () => renderBackupPage().catch((e) => { document.body.textContent = String(e); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
} else if (isWorkPage()) {
  // The extension's own background tab (robots.txt): a page that says what
  // it's doing. The page's hook still answers the extension here.
  window.__vodUnmuterDiag = buildDiag;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderWorkPage); else renderWorkPage();
} else {
  window.__vodUnmuterDiag = buildDiag;
  startUiLoop();
  startWatchLog();
}
