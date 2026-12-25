// A database left by 1.x (twitch.tv's storage outlives the extension, e.g.
// 1.x removed, then this version installed): it isn't read anymore, so it is
// emptied and moved to version 4, and its separate "vod-unmuter-gone" is
// deleted. The menu then works as on a fresh install.
// No live VOD needed: the 1.x records are made up here.
module.exports = {
  name: 'leftover-1x',
  needs: [],
  async run(t) {
    const b = await t.launch();
    await b.page.goto('https://www.twitch.tv/robots.txt');
    await t.sleep(1500);
    const VOD = 'abc123def_leftover_chan_99_1700000000';
    // What 1.x left: a saved part and a VOD record with counters. (The
    // storage worker already opened "vod-unmuter": it lets go when it's deleted.)
    await b.page.evaluate(
      (vod) =>
        new Promise((resolve, reject) => {
          const del = indexedDB.deleteDatabase('vod-unmuter');
          del.onerror = () => reject(del.error);
          del.onsuccess = () => {
            const r = indexedDB.open('vod-unmuter', 1);
            r.onupgradeneeded = () => {
              r.result.createObjectStore('audio');
              r.result.createObjectStore('vods', { keyPath: 'vod' });
            };
            r.onsuccess = () => {
              const tx = r.result.transaction(['audio', 'vods'], 'readwrite');
              tx.objectStore('audio').put({ type: 15, pts: 900000, packets: new Uint8Array(188) }, `${vod}|4`);
              tx.objectStore('vods').put({
                vod,
                channel: 'leftover_chan',
                streamedAt: 1700000000000,
                savedAt: Date.now(),
                segments: 1,
                bytes: 188,
              });
              tx.oncomplete = () => {
                r.result.close();
                const g = indexedDB.open('vod-unmuter-gone', 1);
                g.onupgradeneeded = () => g.result.createObjectStore('gone', { keyPath: 'vod' });
                g.onsuccess = () => {
                  g.result.close();
                  resolve();
                };
              };
            };
          };
        }),
      VOD,
    );
    await b.page.reload();
    const read = () =>
      b.page.evaluate(
        () =>
          new Promise((resolve) => {
            const r = indexedDB.open('vod-unmuter');
            r.onerror = () => resolve(null);
            r.onsuccess = () => {
              const db = r.result;
              const out = { version: db.version, stores: [...db.objectStoreNames].sort() };
              if (!db.objectStoreNames.contains('vods')) {
                db.close();
                resolve(out);
                return;
              }
              const tx = db.transaction(['audio', 'vods']);
              const a = tx.objectStore('audio').count(),
                v = tx.objectStore('vods').count();
              tx.oncomplete = () => {
                db.close();
                indexedDB
                  .databases()
                  .then((dbs) =>
                    resolve(Object.assign(out, { audio: a.result, vods: v.result, dbs: dbs.map((d) => d.name) })),
                  );
              };
            };
          }),
      );
    let s = null;
    for (let i = 0; i < 20 && !(s && s.version === 4); i++) {
      await t.sleep(1000);
      s = await read();
    }
    t.ok(s && s.version === 4, `database opened and moved to version 4 (${s && s.version})`);
    t.ok(
      s && s.stores.join() === 'audio,gone,parts,vods',
      `every store is there, no "meta" (${s && s.stores.join(', ')})`,
    );
    t.ok(s && s.audio === 0 && s.vods === 0, `what 1.x saved is gone (${s && s.audio} part(s), ${s && s.vods} VOD(s))`);
    t.ok(s && s.dbs && !s.dbs.includes('vod-unmuter-gone'), '1.x\'s "vod-unmuter-gone" is deleted');
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    await pop.click('[data-tab="saved"]');
    let list = '';
    for (let i = 0; i < 10 && !list; i++) {
      await t.sleep(1000);
      list = (await pop.innerText('#panel-saved')).replace('Loading…', '').trim();
    }
    t.ok(
      list && !/leftover_chan/.test(list) && !/can't|error/i.test(list),
      `the menu works and lists nothing of 1.x: "${list.replace(/\s+/g, ' ').slice(0, 70)}"`,
    );
  },
};
