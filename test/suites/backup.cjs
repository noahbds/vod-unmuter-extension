// Saved audio exported from one browser and imported into a fresh one.
const fs = require('fs');
const os = require('os');
const path = require('path');
module.exports = {
  name: 'backup',
  needs: ['recent'],
  async run(t) {
    const BACKUP = 'https://www.twitch.tv/robots.txt#vod-unmuter-backup';
    const file = path.join(os.tmpdir(), `vu-backup-${process.pid}.vodunmuter`);
    const a = await t.launch();
    await t.openVod(a.page, t.vods.recent.id);
    const saved = await t.waitSaved(a.page);
    t.ok(saved > 0, `${saved} parts saved`);
    const bp = await a.ctx.newPage();
    await bp.goto(BACKUP);
    await bp.waitForSelector('button:has-text("Download backup")', { timeout: 20000 });
    const [dl] = await Promise.all([bp.waitForEvent('download'), bp.click('button:has-text("Download backup")')]);
    await dl.saveAs(file);
    t.ok(fs.statSync(file).size > 1000, `backup file written (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)`);
    await a.close();
    const b = await t.launch();
    await b.page.goto(BACKUP);
    await b.page.waitForSelector('input[type=file]', { timeout: 20000 });
    await b.page.setInputFiles('input[type=file]', file);
    await t.sleep(800);
    await b.page.click('button:has-text("Import")');
    let status = '';
    for (let i = 0; i < 60 && !/Imported|failed/.test(status); i++) {
      await t.sleep(1000);
      status = await b.page.innerText('.card:last-of-type .actions span');
    }
    const list = await b.page.evaluate(() => window.__vodUnmuterStore.list());
    t.ok(
      list.length === 1 && list[0].segments === saved,
      `imported ${list[0] && list[0].segments} / ${saved} parts (${status})`,
    );
    await b.page.setInputFiles('input[type=file]', {
      name: 'bad.vodunmuter',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('hello'),
    });
    await t.sleep(500);
    t.ok(
      /not a VOD Unmuter backup/.test(await b.page.innerText('.card:last-of-type p')),
      'a wrong file is refused clearly',
    );
    fs.rmSync(file, { force: true });
  },
};
