// Hook module, page only (never in the player worker): see src/hook/page-entry.js.

import { scope } from '../shared/scope.js';

// The viewer's Twitch login ("auth-token" cookie). It only ever goes to Twitch.
export function twitchLogin() {
  const m = scope.document.cookie.match(/(?:^|;\s*)auth-token=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
