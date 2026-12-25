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
    t.ok(/(All|\d+ of \d+ parts) saved/.test(list), `list says how much is saved: "${list.slice(0, 90)}…"`);
    const act = async (p, label) => {
      await p.click('#saved button.more');
      await p.click(`.row-menu >> text=${label}`);
    };
    await act(pop, 'Pin');
    await t.sleep(1500);
    t.ok(/Pinned/.test(await pop.innerText('#saved')), 'pin works');
    const [exp] = await Promise.all([b.ctx.waitForEvent('page'), act(pop, 'Export')]);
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
      /(All|\d+ of \d+ parts) saved/.test(cached) && (await pop2.$('#saved button.more')),
      'full list, still editable, with no Twitch tab',
    );
    t.ok(
      /Updated /.test(await pop2.innerText('#storage')),
      'shown from the extension\'s copy of the list ("Updated …")',
    );
    t.ok(!b.ctx.pages().some((p) => /twitch\.tv/.test(p.url())), 'no Twitch tab opened just to look');
    await act(pop2, 'Delete');
    await t.sleep(500);
    t.ok(!(await pop2.$('#saved .item')) && (await pop2.isVisible('#undoBar')), 'deleted, with Undo');
    await pop2.click('#undoBar button');
    await t.sleep(500);
    t.ok(!!(await pop2.$('#saved .item')), 'Undo brings it back');
    await pop2.click('[data-tab="auto"]');
    await t.sleep(500);
    t.ok(/\+ /.test(await pop2.innerText('#suggest')), 'suggests auto-saving the channel');
    await pop2.click('[data-tab="saved"]');
    await act(pop2, 'Delete');
    await t.sleep(45000);
    const left = await pop2.evaluate(() => chrome.storage.local.get(['savedCache', 'pendingDelete']));
    t.ok(!left.savedCache.vods.length && !left.pendingDelete.length, 'deleted for good after 30 s, menu left open');
    await pop2.click('[data-tab="help"]');
    t.ok(/Status: OK/.test(await pop2.innerText('#status')), 'menu status: OK');
    t.ok(/ok/.test(await pop2.getAttribute('#statusDot', 'class')), 'green status dot in the header');
  },
};
