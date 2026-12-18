// Bundle entry: the storage worker. build.mjs bundles it into a string that
// the page's hook carries (__VU_STORE_WORKER__) and starts as a Worker of
// the page (hook/page-only/store-relay.js).
//
// It runs on the page's own origin (www.twitch.tv), so saved audio lives in
// twitch.tv's storage: it stays when the extension is removed or
// reinstalled. (It goes when twitch.tv's site data is cleared: backups are the
// safety net for that.) Being a worker, compression to AAC (compress-db.js)
// never slows the page or Twitch's video player down.
//
// The page hands it one end of a MessageChannel; port-server.js answers on it.
import { serve, serveChannel } from './port-server.js';
import '../dev/collect/store-worker/store-tools.js'; // dev version only: empty in the release build (build.mjs)

self.addEventListener('message', (ev) => {
  if (!ev.data || ev.data.type !== 'vod-unmuter-store' || !ev.ports || !ev.ports[0]) return;
  const port = ev.ports[0];
  serve(port);
  if (ev.data.channel && serveChannel(ev.data.channel)) {
    port.postMessage({ directChannel: true });
  }
});
