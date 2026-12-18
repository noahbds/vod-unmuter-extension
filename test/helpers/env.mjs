// The hook's modules (src/shared … src/player) run inside installUnmuteHook,
// whose argument is `scope` (the page's window, or the player worker's self).
// Run on their own in Node, as ES modules, they find `scope` and the web APIs
// they use on globalThis: set them up here BEFORE importing a module.
import { createFakeIndexedDB, FakeKeyRange } from './fake-idb.mjs';
import fs from 'node:fs';
import nodeModule from 'node:module';

// The build inlines imported .png files as data: URLs (build.mjs, the
// extension's logo on ui/full-pages/work-page.js): Node does the same here.
nodeModule.registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.png')) return next(url, context);
    const dataUrl = 'data:image/png;base64,' + fs.readFileSync(new URL(url)).toString('base64');
    return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(dataUrl)};` };
  },
});

export const posted = []; // what the hook sent on its BroadcastChannel
export let storeReady = null; // resolves once the storage host is connected

export function setupHookEnv({ page = true, fetch, idb } = {}) {
  class FakeChannel {
    constructor(name) {
      this.name = name;
    }
    addEventListener() {}
    postMessage(m) {
      posted.push(structuredClone(m));
    }
    close() {}
  }
  globalThis.BroadcastChannel = FakeChannel; // Node's real one would keep the process alive
  globalThis.IDBKeyRange = FakeKeyRange;
  const indexedDB = idb || createFakeIndexedDB();
  globalThis.scope = globalThis.__vuScope = Object.assign(
    { indexedDB, fetch: fetch || (async () => new Response('', { status: 404 })), __vodUnmuterTab: 'testtab1' },
    page ? { document: { cookie: '' }, location: { origin: 'https://www.twitch.tv' } } : {},
  );
  // Saved audio: an in-process storage host (src/store-worker/, as in the
  // extension's frame) on the fake IndexedDB, connected like the page does.
  storeReady = Promise.all([
    import(src('hook/saved-audio/store-client.js')),
    import(src('store-worker/port-server.js')),
  ]).then(([client, host]) => {
    const { port1, port2 } = new MessageChannel();
    host.serve(port1);
    client.connectStore(port2);
    port1.unref();
    port2.unref(); // (after the listeners: they would ref them again) don't keep the test process alive
  });
  // Keep the logs out of the test output, but available to assertions.
  globalThis.__logs = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...a) => {
      globalThis.__logs.push({ level, text: a.join(' ') });
    };
  }
  return { scope: globalThis.scope, indexedDB };
}

export const src = (rel) => new URL(`../../src/${rel}`, import.meta.url).href;
