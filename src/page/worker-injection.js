// Page only (src/page/): never part of the player worker's copy of the hook.
// `hookSource` is the code to prepend (see src/hook/page-entry.js).

//
// 2) Get the same hook to run first inside Twitch's player worker. (The
//    player binds `self.fetch` when it starts, so the hook must already be
//    in place: it is prepended to the worker's code.) Two ways, because
//    other extensions (ad blockers, etc.) also replace `Worker`, and
//    depending on which loads first, theirs can start the player without
//    going through ours:
//    a. when the player's code is put in a Blob (Twitch, and most
//       extensions, create the worker from a Blob): works whatever the
//       order of the extensions;
//    b. when a Worker is created from anything else.
export function hookPlayerWorkers(hookSource) {
  const MARK = '__vodUnmuterHooked';
  const isPlayerWorkerCode = (text) => /amazon-ivs-wasmworker|wasmworker\.min/.test(text);

  // The text of Blobs made from strings, remembered so that (b) doesn't have
  // to read a worker's code back with a synchronous request (slow, and a
  // console warning in Firefox).
  const blobText = new WeakMap(); // Blob -> its text
  const urlText = new Map();      // blob: URL -> its text
  const utf8 = new TextDecoder();

  const partToText = (p) => {
    if (typeof p === 'string') return p;
    if (p instanceof ArrayBuffer) return utf8.decode(p);
    if (ArrayBuffer.isView(p)) return utf8.decode(p);
    return null;
  };
  // Only Blobs that can be a worker's code are read: no type, or a script
  // type, and not huge. Images, video and other data made into Blobs on
  // twitch.tv are left alone (decoding them would only make garbage).
  const MAX_CODE_BYTES = 16e6;
  const mayBeCode = (list, options) => {
    const type = String((options && options.type) || '').toLowerCase();
    if (type && !/javascript|ecmascript/.test(type)) return false;
    let bytes = 0;
    for (const p of list) bytes += typeof p === 'string' ? p.length : p && p.byteLength !== undefined ? p.byteLength : p && p.size !== undefined ? p.size : 0;
    return bytes <= MAX_CODE_BYTES;
  };

  const OriginalBlob = window.Blob;
  window.Blob = class extends OriginalBlob {
    constructor(parts, options) {
      let text = null;
      try {
        const list = parts ? Array.from(parts) : [];
        const decoded = list.length && mayBeCode(list, options) ? list.map(partToText) : [];
        if (decoded.length && decoded.every((s) => s !== null)) {
          text = decoded.join('');
          if (isPlayerWorkerCode(text) && !text.includes(MARK)) { parts = [hookSource].concat(list); text = hookSource + text; }
        }
      } catch (e) { text = null; /* leave it as it was */ }
      super(parts, options);
      if (text !== null) blobText.set(this, text);
    }
  };

  const originalCreateURL = URL.createObjectURL;
  const originalRevokeURL = URL.revokeObjectURL;
  URL.createObjectURL = function (obj) {
    const url = originalCreateURL.call(URL, obj);
    try { if (obj && blobText.has(obj)) urlText.set(url, blobText.get(obj)); } catch (e) { /* ignore */ }
    return url;
  };
  URL.revokeObjectURL = function (url) {
    urlText.delete(url);
    return originalRevokeURL.call(URL, url);
  };

  const OriginalWorker = window.Worker;
  window.Worker = class extends OriginalWorker {
    constructor(scriptURL, options) {
      let finalURL = scriptURL;
      try {
        const isModule = !!(options && options.type === 'module');
        const src = scriptURL instanceof URL ? scriptURL.href : String(scriptURL);
        let code = null;
        if (src.startsWith('blob:')) {
          let text = urlText.get(src);
          if (text === undefined && !isModule) {
            // A Blob we didn't see being made: read its code back.
            const xhr = new XMLHttpRequest();
            xhr.open('GET', src, false);
            xhr.overrideMimeType('text/javascript'); // (else Firefox tries to parse it as XML)
            xhr.send();
            text = xhr.responseText;
          }
          // Already hooked by (a)? Then leave it alone.
          if (text !== undefined && !text.includes(MARK)) code = hookSource + text;
        } else if (isPlayerWorkerCode(src)) {
          // Only the player's worker: wrapping makes the worker's own
          // address a blob: one, which would break relative URLs in others.
          const href = JSON.stringify(new URL(src, location.href).href);
          code = hookSource + (isModule ? `import ${href};` : `importScripts(${href});`);
        }
        if (code) finalURL = URL.createObjectURL(new OriginalBlob([code], { type: 'text/javascript' }));
      } catch (e) {
        console.warn('[VOD Unmuter] could not wrap worker, using the original', e);
        finalURL = scriptURL;
      }
      super(finalURL, options);
    }
  };
}
