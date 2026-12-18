/**
 * Page only (src/hook/page-only/): never part of the player worker's copy of the hook.
 *
 * Gets the same hook to run first inside Twitch's player worker. (The player
 * binds `self.fetch` when it starts, so the hook must already be in place: it
 * is prepended to the worker's code, `hookSource`: see src/hook/hook-page.js.)
 * Two ways, because other extensions (ad blockers, etc.) also replace
 * `Worker`, and depending on which loads first, theirs can start the player
 * without going through ours:
 *  a. when the player's code is put in a Blob (Twitch, and most extensions,
 *     create the worker from a Blob): works whatever the order of the
 *     extensions;
 *  b. when a Worker is created from anything else.
 * The text of Blobs made from strings is remembered (by Blob, and by blob:
 * URL), so that (b) doesn't have to read a worker's code back with a
 * synchronous request (slow, and a console warning in Firefox). Only Blobs that can be a worker's code are read: no type, or a script type,
 *   and not huge. Images, video and other data made into Blobs on twitch.tv are
 *   left alone (decoding them would only make garbage).
 */
export function hookPlayerWorkers(hookSource) {
  const MARK = '__vodUnmuterHooked';
  const isPlayerWorkerCode = (text) => /amazon-ivs-wasmworker|wasmworker\.min/.test(text);

  const blobText = new WeakMap();
  const urlText = new Map();
  const utf8 = new TextDecoder();

  const partToText = (p) => {
    if (typeof p === 'string') return p;
    if (p instanceof ArrayBuffer || ArrayBuffer.isView(p)) return utf8.decode(p);
    return null;
  };
  const MAX_CODE_BYTES = 16e6;
  const mayBeCode = (list, options) => {
    const type = String((options && options.type) || '').toLowerCase();
    if (type && !/javascript|ecmascript/.test(type)) return false;
    let bytes = 0;
    for (const p of list)
      bytes +=
        typeof p === 'string'
          ? p.length
          : p && p.byteLength !== undefined
            ? p.byteLength
            : p && p.size !== undefined
              ? p.size
              : 0;
    return bytes <= MAX_CODE_BYTES;
  };

  const OriginalBlob = window.Blob;
  window.Blob = class extends OriginalBlob {
    /** Makes the Blob, remembering its text when it can be a worker's code (else none). */
    constructor(parts, options) {
      let text = null;
      try {
        const list = parts ? Array.from(parts) : [];
        const decoded = list.length && mayBeCode(list, options) ? list.map(partToText) : [];
        if (decoded.length && decoded.every((s) => s !== null)) {
          text = decoded.join('');
          if (isPlayerWorkerCode(text) && !text.includes(MARK)) {
            parts = [hookSource].concat(list);
            text = hookSource + text;
          }
        }
      } catch (e) {
        text = null;
      }
      super(parts, options);
      if (text !== null) blobText.set(this, text);
    }
  };

  const originalCreateURL = URL.createObjectURL;
  const originalRevokeURL = URL.revokeObjectURL;
  URL.createObjectURL = function (obj) {
    const url = originalCreateURL.call(URL, obj);
    try {
      if (obj && blobText.has(obj)) urlText.set(url, blobText.get(obj));
    } catch (e) {}
    return url;
  };
  URL.revokeObjectURL = function (url) {
    urlText.delete(url);
    return originalRevokeURL.call(URL, url);
  };

  const OriginalWorker = window.Worker;
  window.Worker = class extends OriginalWorker {
    /**
     * A Blob we didn't see being made has its code read back (as JavaScript,
     * or Firefox tries to parse it as XML). Code already hooked by (a) is left
     * alone. Only the player's worker is wrapped: wrapping makes the worker's
     * own address a blob: one, which would break relative URLs in others.
     */
    constructor(scriptURL, options) {
      let finalURL = scriptURL;
      try {
        const isModule = !!(options && options.type === 'module');
        const src = scriptURL instanceof URL ? scriptURL.href : String(scriptURL);
        let code = null;
        if (src.startsWith('blob:')) {
          let text = urlText.get(src);
          if (text === undefined && !isModule) {
            const xhr = new XMLHttpRequest();
            xhr.open('GET', src, false);
            xhr.overrideMimeType('text/javascript');
            xhr.send();
            text = xhr.responseText;
          }
          if (text !== undefined && !text.includes(MARK)) code = hookSource + text;
        } else if (isPlayerWorkerCode(src)) {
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
