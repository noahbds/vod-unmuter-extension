// Saved audio is made smaller ("High" saved quality, the default: AAC 96 kbps)
// by the storage worker (a worker of the page), not in Twitch's player.
// The first part of each muted stretch keeps the end of the part before it
// (`lead`), so compressing needs no network and joins seamlessly.
module.exports = {
  name: 'compress',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    await t.openVod(b.page, t.vods.recent.id);
    const saved = await t.waitSaved(b.page);
    t.ok(saved > 0, `${saved} parts saved`);
    // Saved audio is in twitch.tv's storage: read it from the Twitch page.
    const read = () =>
      b.page.evaluate(
        () =>
          new Promise((resolve) => {
            const r = indexedDB.open('vod-unmuter');
            r.onsuccess = () => {
              const tx = r.result.transaction(['audio', 'parts']);
              const recs = tx.objectStore('audio').getAll();
              const keys = tx.objectStore('audio').getAllKeys();
              const parts = tx.objectStore('parts').getAll();
              tx.oncomplete = () =>
                resolve({
                  fmts: recs.result.reduce((m, x) => {
                    const k = x.fmt + (x.kbps ? x.kbps : '');
                    m[k] = (m[k] || 0) + 1;
                    return m;
                  }, {}),
                  leads: recs.result.filter((x) => x.lead && x.lead.byteLength > 0).length,
                  trails: recs.result.filter((x) => x.trail && x.trail.byteLength > 0).length,
                  nums: keys.result.map((k) => Number(String(k).split('|')[1])),
                  bytes: parts.result.reduce((n, p) => n + p.bytes, 0),
                  real: recs.result.reduce((n, x) => n + x.data.byteLength, 0),
                  notAac: recs.result
                    .map((x, i) => [x, keys.result[i]])
                    .filter(([x]) => x.fmt !== 'aac')
                    .map(([x, k]) => ({ key: String(k).split('|')[1], fmt: x.fmt, bytes: x.data.byteLength })),
                  maxNum: Math.max(...keys.result.map((k) => Number(String(k).split('|')[1]))),
                });
            };
          }),
      );
    // Compression starts 15 s after the check, then takes a few seconds.
    let s = await read();
    // A part whose lossless copy is already smaller than AAC 96 kbps would be
    // (a quiet intro: about 64 kbps) is rightly kept as it is.
    const AAC96_PART = (96000 / 8) * 10;
    const done = (x) => (x.fmts.aac96 || 0) + x.notAac.filter((p) => p.bytes < AAC96_PART).length;
    for (let i = 0; i < 40 && !(done(s) >= saved); i++) {
      await t.sleep(3000);
      s = await read();
    }
    t.ok(
      done(s) === saved,
      `every saved part re-encoded to AAC 96 kbps, or kept when already smaller (${JSON.stringify(s.fmts)}${s.notAac.length ? ', not: ' + JSON.stringify(s.notAac) + ', last part ' + s.maxNum : ''})`,
    );
    const nums = new Set(s.nums);
    const starts = s.nums.filter((n) => !nums.has(n - 1)).length;
    t.ok(
      s.leads >= 1 && s.leads <= starts,
      `parts starting a stretch keep the end of the part before (${s.leads} of ${starts} stretches)`,
    );
    // And the last part of each keeps the start of the part after (not the
    // VOD's last part: nothing plays after it).
    const ends = s.nums.filter((n) => !nums.has(n + 1)).length;
    t.ok(
      s.trails >= 1 && s.trails <= ends,
      `parts ending a stretch keep the start of the part after (${s.trails} of ${ends} stretches)`,
    );
    t.ok(s.bytes === s.real, `VOD totals follow the new sizes (${(s.bytes / 1e6).toFixed(2)} MB)`);
    const panel = await b.page.evaluate(() => (document.querySelector('.vu-panel') || {}).textContent || '');
    t.ok(!/Compressing/.test(panel), 'the panel is done compressing');
  },
};
