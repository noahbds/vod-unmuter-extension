// Test double: grabs the original Worker before anyone else, then takes over
// Worker later, starting the player with the ORIGINAL Worker (bypassing other
// extensions' Worker wrappers). Worst case for VOD Unmuter.
(() => {
  const NativeWorker = window.Worker;
  const NativeBlob = window.Blob;
  window.__otherExt = { workers: 0 };
  setTimeout(() => {
    window.Worker = function (url, opts) {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', String(url), false); xhr.send();
      const code = '/* other extension was here */\n' + xhr.responseText;
      window.__otherExt.workers++;
      return new NativeWorker(URL.createObjectURL(new NativeBlob([code])), opts);
    };
  }, 0);
})();
