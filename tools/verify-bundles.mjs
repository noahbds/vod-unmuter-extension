// Runs the built bundles in fake page and player-worker globals that have only
// standard JavaScript plus the web APIs listed here, and checks that they boot
// the way Twitch will run them. Used by tools/build.mjs (the build stops if a
// check fails).
import vm from 'node:vm';

/** What the page exposes, used by ui.js, bridge.js (through the page). */
const STORE_API = [
  'list',
  'remove',
  'removeMany',
  'expire',
  'exportSaved',
  'importSaved',
  'readBackupHeader',
  'clearGone',
  'compressSaved',
  'pin',
];
const DEBUG_API = [
  'jobs',
  'renditions',
  'scanTs',
  'extractAudio',
  'spliceAudio',
  'listSaved',
  'loadRecord',
  'recordToAudio',
  'muxAdts',
  'splitAdts',
  'packetsToAdts',
];
/**
 * Functions that only exist in the page's modules (src/hook/page-only/): the player
 * worker's copy must not contain them.
 */
const PAGE_ONLY_NAMES = ['autoSave', 'readFollows', 'hookPlayerWorkers', 'startPageBridge', 'startStoreRelay'];

/**
 * A fake global of `kind` ('page' or 'worker').
 * - The storage channels ("vod-unmuter-store:<tab>") really deliver between the
 *   sandboxes that share `opts.bus` (page and its workers); the others only
 *   record what was posted (tests deliver those by hand).
 * - Workers are only recorded, except the storage worker (the page's
 *   "vod-unmuter-store" message): its port goes to `opts.storeHost`
 *   (src/store-worker/port-server.js on a fake IndexedDB), or nowhere.
 * - MessageChannel is Node's, with both ports unref'd once listened to (or
 *   Node never exits).
 */
function makeSandbox(kind, opts = {}) {
  const rec = {
    console: [],
    posted: [],
    channels: [],
    workers: [],
    windowMessages: [],
    windowListeners: [],
    blobs: new Map(),
  };
  let blobId = 0;
  class SandboxURL extends URL {
    static createObjectURL(obj) {
      const u = `blob:https://www.twitch.tv/${++blobId}`;
      rec.blobs.set(u, obj);
      return u;
    }
    static revokeObjectURL(u) {
      rec.blobs.delete(u);
    }
  }
  class FakeChannel {
    constructor(name) {
      this.name = name;
      this.listeners = [];
      rec.channels.push(this);
      if (opts.bus && name.startsWith('vod-unmuter-store:')) (opts.bus[name] = opts.bus[name] || []).push(this);
    }
    addEventListener(type, fn) {
      if (type === 'message') this.listeners.push(fn);
    }
    postMessage(data) {
      if (opts.bus && this.name.startsWith('vod-unmuter-store:')) {
        for (const other of opts.bus[this.name] || []) {
          if (other === this) continue;
          const copy = structuredClone(data);
          setImmediate(() => {
            for (const fn of other.listeners) fn({ data: copy });
          });
        }
        return;
      }
      rec.posted.push(structuredClone(data));
    }
    close() {}
  }
  const say =
    (level) =>
    (...args) =>
      rec.console.push({ level, text: args.map(String).join(' ') });
  const g = {
    console: { log: say('log'), info: say('info'), debug: say('debug'), warn: say('warn'), error: say('error') },
    setTimeout: opts.timers ? setTimeout : () => 0,
    clearTimeout: opts.timers ? clearTimeout : () => {},
    URL: SandboxURL,
    Blob,
    Response,
    Request,
    Headers,
    AbortController,
    TextEncoder,
    TextDecoder,
    CompressionStream,
    DecompressionStream,
    structuredClone,
    queueMicrotask,
    BroadcastChannel: FakeChannel,
    fetch: opts.fetch || (async () => new Response('', { status: 404 })),
    indexedDB: opts.indexedDB,
    IDBKeyRange: opts.IDBKeyRange,
  };
  if (kind === 'page') {
    Object.assign(g, {
      document: { cookie: '' },
      location: { origin: 'https://www.twitch.tv', href: 'https://www.twitch.tv/videos/1' },
      navigator: {},
      Worker: class {
        constructor(url, options) {
          this.url = String(url);
          this.options = options;
          rec.workers.push(this);
        }
        addEventListener() {}
        postMessage(msg, transfer) {
          if (!msg || msg.type !== 'vod-unmuter-store' || !transfer || !transfer[0]) return;
          rec.storeWorker = this;
          if (opts.storeHost) opts.storeHost(transfer[0]);
        }
      },
      MessageChannel: class {
        constructor() {
          const c = new MessageChannel();
          this.port1 = c.port1;
          this.port2 = c.port2;
          setImmediate(() => {
            try {
              c.port1.unref();
              c.port2.unref();
            } catch (e) {}
          });
        }
      },
      XMLHttpRequest: class {
        open() {
          throw new Error('sync XHR in the sandbox');
        }
      },
      addEventListener(type, fn) {
        if (type === 'message') rec.windowListeners.push(fn);
      },
      postMessage(data) {
        rec.windowMessages.push(data);
      },
    });
  }
  const ctx = vm.createContext(g);
  const global = vm.runInContext('globalThis', ctx);
  global[kind === 'page' ? 'window' : 'self'] = global;
  return { ctx, global, rec, run: (code, filename) => vm.runInContext(code, ctx, { filename }) };
}

/**
 * Boots the built hook as Twitch would: in the page, then in a player worker
 * made from a Blob (the page and its worker share the storage channels).
 * Throws if anything is off.
 * - Loading the bundle a second time does nothing.
 * - a. Twitch makes its player worker from a Blob of its code.
 * - The page started its storage worker, which isn't given the player's hook.
 * - b. The player's worker made from a URL gets the hook too; other workers and
 *   one already hooked are left alone.
 */
export async function sandboxCheck(code, opts = {}) {
  const fail = (msg) => {
    throw new Error('sandbox: ' + msg);
  };
  opts = Object.assign({ bus: {} }, opts);
  const page = makeSandbox('page', opts);
  page.run(code, 'dist/hook.js');
  const w = page.global;
  if (!w.__vodUnmuterLoaded || !w.__vodUnmuterHooked) fail('the page was not hooked');
  if (!/^[a-z0-9]{1,8}$/.test(w.__vodUnmuterTab)) fail('no tab id');
  if (!w.__vodUnmuterStore || STORE_API.some((k) => typeof w.__vodUnmuterStore[k] !== 'function'))
    fail(`__vodUnmuterStore must have ${STORE_API.join(', ')}`);
  if (!w.__vodUnmuterAuto || typeof w.__vodUnmuterAuto.save !== 'function') fail('no __vodUnmuterAuto.save');
  if (!w.__vodUnmuterDebug || DEBUG_API.some((k) => !(k in w.__vodUnmuterDebug)))
    fail(`__vodUnmuterDebug must have ${DEBUG_API.join(', ')}`);

  const hookedFetch = w.fetch;
  page.run(code, 'dist/hook.js (again)');
  if (w.fetch !== hookedFetch) fail('the page was hooked twice');

  const playerCode = '/* amazon-ivs-wasmworker */ void 0;\n';
  const blob = page.run(`new Blob([${JSON.stringify(playerCode)}])`);
  const workerCode = await blob.text();
  if (!workerCode.startsWith(`self.__vodUnmuterTab = ${JSON.stringify(w.__vodUnmuterTab)};\n(() => {`))
    fail("the player's Blob was not given the hook");
  if (!workerCode.endsWith('})();\n' + playerCode)) fail("the player's own code must follow the hook");
  const leaked = PAGE_ONLY_NAMES.filter((n) => workerCode.includes(n));
  if (leaked.length) fail(`the player worker's copy contains page-only code: ${leaked.join(', ')}`);
  const store = page.rec.storeWorker;
  if (!store) fail('the page did not start its storage worker');
  const storeCode = await page.rec.blobs.get(store.url).text();
  if (
    !storeCode.startsWith('/* __vodUnmuterHooked */') ||
    storeCode.includes('installUnmuteHook') ||
    storeCode.includes('self.__vodUnmuterTab')
  )
    fail('the storage worker must run only the storage code');
  const others = () => page.rec.workers.filter((x) => x !== store);
  const playerUrl = 'https://assets.twitch.tv/assets/amazon-ivs-wasmworker.min-1.js';
  page.run(`new Worker(${JSON.stringify(playerUrl)})`);
  const wrapped = await page.rec.blobs.get(others()[0].url).text();
  if (!wrapped.endsWith(`importScripts(${JSON.stringify(playerUrl)});`))
    fail("the player's Worker from a URL was not wrapped");
  page.run('new Worker("https://www.twitch.tv/other-worker.js")');
  if (others()[1].url !== 'https://www.twitch.tv/other-worker.js') fail("a Worker that isn't the player's was wrapped");
  const hookedUrl = page.run('URL.createObjectURL')(blob);
  page.run(`new Worker(${JSON.stringify(hookedUrl)})`);
  if (others()[2].url !== hookedUrl) fail('an already hooked worker was hooked twice');

  const worker = makeSandbox('worker', opts);
  const ownFetch = worker.global.fetch;
  worker.run(workerCode, 'player-worker.js');
  const s = worker.global;
  if (!s.__vodUnmuterHooked || s.__vodUnmuterTab !== w.__vodUnmuterTab) fail('the player worker was not hooked');
  if (s.fetch === ownFetch || typeof s.fetch !== 'function') fail("the worker's fetch was not hooked");
  if (s.__vodUnmuterStore || s.__vodUnmuterAuto) fail("the worker must not expose the page's store");
  if (!s.__vodUnmuterDebug || DEBUG_API.some((k) => !(k in s.__vodUnmuterDebug)))
    fail('no __vodUnmuterDebug in the worker');
  if (!worker.rec.posted.some((m) => m.type === 'hello' && m.where === 'player' && m.tab === w.__vodUnmuterTab))
    fail('the worker did not say hello on the channel');

  await new Promise((r) => setImmediate(r));
  const problems = [...page.rec.console, ...worker.rec.console].filter((l) => /^(warn|error)$/.test(l.level));
  if (problems.length) fail('console: ' + problems.map((l) => l.text).join(' | '));
  return { page, worker, workerCode };
}

/** Boots the built ui.js in a minimal fake page context. */
export async function uiSandboxCheck(uiCode, opts = {}) {
  const fail = (msg) => {
    throw new Error('ui sandbox: ' + msg);
  };
  const page = makeSandbox('page', opts);
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag || '').toUpperCase();
      this.children = [];
      this.style = { setProperty() {} };
      this.attrs = {};
      this.classList = { toggle() {}, add() {}, remove() {} };
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    getAttribute(k) {
      return this.attrs[k] ?? null;
    }
    addEventListener() {}
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    remove() {}
    contains() {
      return false;
    }
  }
  Object.assign(page.global, {
    Node: FakeNode,
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    getComputedStyle: () => ({ direction: 'ltr' }),
    location: {
      origin: 'https://www.twitch.tv',
      hostname: 'www.twitch.tv',
      pathname: '/videos/1',
      search: '',
      hash: '',
      href: 'https://www.twitch.tv/videos/1',
    },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/140.0' },
    document: {
      cookie: '',
      title: 'Stream - Twitch',
      readyState: 'complete',
      head: new FakeNode('head'),
      body: new FakeNode('body'),
      documentElement: new FakeNode('html'),
      createElement: (t) => new FakeNode(t),
      createElementNS: (_, t) => new FakeNode(t),
      createTextNode: (t) => new FakeNode('#text:' + t),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
  });
  page.run(uiCode, 'dist/ui.js');
  if (!page.global.__vodUnmuterUI) fail('__vodUnmuterUI was not set');
  if (typeof page.global.__vodUnmuterDiag !== 'function') fail('__vodUnmuterDiag was not exposed');
  if (!page.rec.posted.some((m) => m.type === 'hello')) fail('ui.js did not say hello on the channel');
  const problems = page.rec.console.filter((l) => /^(warn|error)$/.test(l.level));
  if (problems.length) fail('console: ' + problems.map((l) => l.text).join(' | '));
  return page;
}
