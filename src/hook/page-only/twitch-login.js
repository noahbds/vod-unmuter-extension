// Hook module, page only (never in the player worker): see src/hook/hook-page.js.

import { scope } from '../../common/global-scope.js';

// The viewer's Twitch login ("auth-token" cookie). It only ever goes to Twitch.
export function twitchLogin() {
  const m = scope.document.cookie.match(/(?:^|;\s*)auth-token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
