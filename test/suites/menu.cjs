// The menu's saved list: how much is saved, pin, export of one VOD, and the
// full list (still editable) when no Twitch tab is open: shown from the
// extension's copy of the list, without opening a Twitch tab.
module.exports = {
  name: 'menu-saved-list',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    await t.openVod(b.page, t.vods.recent.id);
    await t.waitSaved(b.page);
    const pop = await b.ctx.newPage();
    await pop.goto(b.popupUrl);
    await pop.click('[data-tab="saved"]');
    await t.sleep(2500);
    const list = (await pop.innerText('#saved')).replace(/\s+/g, ' ');
    t.ok(
      /\d+ \/ \d+ parts/.test(list) && /deleted by Twitch before saving|parts · /.test(list),
      `list says how much is saved: "${list.slice(0, 90)}…"`,
    );
    await pop.click('button[aria-label^="Pin"]');
    await t.sleep(1500);
    t.ok((await pop.getAttribute('button[aria-label^="Unpin"]', 'aria-pressed')) === 'true', 'pin works');
    const [exp] = await Promise.all([b.ctx.waitForEvent('page'), pop.click('button[aria-label^="Export"]')]);
    await t.sleep(3000);
    const boxes = await exp.evaluate(() =>
      [...document.querySelectorAll('input[type=checkbox]')].map((c) => c.checked),
    );
    t.ok(
      /vod-unmuter-backup&vod=/.test(exp.url()) && boxes.length === 1 && boxes[0],
      'export opens the backup page with that VOD selected',
    );
    await exp.close();
    await b.page.close();
    const pop2 = await b.ctx.newPage();
    await pop2.goto(b.popupUrl);
    await pop2.click('[data-tab="saved"]');
    await t.sleep(2000);
    const cached = await pop2.innerText('#saved');
    t.ok(
      /\d+ \/ \d+ parts/.test(cached) && (await pop2.$('button[aria-label^="Delete saved audio"]')),
      'full list, still editable, with no Twitch tab',
    );
    t.ok(
      /Updated /.test(await pop2.innerText('#storage')),
      'shown from the extension\'s copy of the list ("Updated …")',
    );
    t.ok(!b.ctx.pages().some((p) => /twitch\.tv/.test(p.url())), 'no Twitch tab opened just to look');
    await pop2.click('[data-tab="auto"]');
    t.ok(/\+ /.test(await pop2.innerText('#suggest')), 'suggests auto-saving the channel');
    await pop2.click('[data-tab="help"]');
    t.ok(/Status: OK/.test(await pop2.innerText('#status')), 'menu status: OK');
    t.ok(/ok/.test(await pop2.getAttribute('#statusDot', 'class')), 'green status dot in the header');
  },
};
