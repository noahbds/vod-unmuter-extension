// Bundle entry: dist/*/src/store/host.js, loaded by host.html.
//
// host.html is the storage host: a hidden frame that bridge.js puts in
// twitch.tv pages. It runs on the extension's own origin, so the saved audio
// lives in the extension's storage (kept when twitch.tv's site data is
// cleared, and with the extension's own quota), not in twitch.tv's.
//
// bridge.js hands it one end of a MessageChannel (the page's hook gets the
// other end); each port is served by serve.js.
import { serve } from './serve.js';

const TWITCH = /^https:\/\/www\.twitch\.tv$/;

window.addEventListener('message', (ev) => {
  if (!TWITCH.test(ev.origin) || !ev.data || ev.data.type !== 'vod-unmuter-store' || !ev.ports || !ev.ports[0]) return;
  serve(ev.ports[0]);
});
