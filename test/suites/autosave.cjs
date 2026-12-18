// Auto-save of a channel's recent VOD, without opening it: notification,
// toolbar badge while running, and the menu's status. With no Twitch tab
// open, it runs in its own background tab (twitch.tv/robots.txt), which
// closes when nothing needs it, and a leftover one is closed by the next run.
module.exports = {
  name: 'auto-save',
  needs: ['recent'],
  async run(t) {
    const b = await t.launch();
    const pop = b.page;
    await pop.goto(b.popupUrl);
    await t.sleep(1000);
    await pop.click('[data-tab="auto"]');
    await pop.check('#notify');
    await pop.fill('#channelInput', t.vods.recent.channel);
    await pop.click('#addChannel button[type=submit]');
    const workTabs = () =>
      pop
        .evaluate(
          async () =>
            (await chrome.tabs.query({ url: 'https://www.twitch.tv/robots.txt*' })).filter((x) =>
              /#vod-unmuter-work/.test(x.url || x.pendingUrl || ''),
            ).length,
        )
        .catch(() => -1);
    let running = false,
      done = null,
      sawTab = false;
    // (A big channel takes minutes: near the storage limit, what is saved is
    // compressed before the next VOD.)
    for (let i = 0; i < 480; i++) {
      await t.sleep(1000);
      const st = await pop
        .evaluate(async () => ({
          badge: await chrome.action.getBadgeText({}),
          notes: Object.keys(await chrome.notifications.getAll()).length,
          vods: Object.values((await chrome.storage.local.get({ autoState: {} })).autoState.vods || {}),
        }))
        .catch(() => null);
      if (!st) continue;
      if (st.badge === '…') running = true;
      if (!sawTab && (await workTabs()) > 0) sawTab = true;
      const v = st.vods.find((x) => x.lastRun && !x.running && x.saved > 0);
      if (v && st.notes > 0 && st.badge === '') {
        done = v;
        break;
      }
    }
    t.ok(running, 'toolbar badge showed "…" while saving');
    t.ok(
      done,
      done
        ? `saved ${done.saved} / ${done.restorable} of a VOD without opening it, with a notification`
        : 'auto-save finished',
    );
    t.ok(sawTab, 'with no Twitch tab open, it ran in its own background Twitch tab');
    // Closed once the run is over (looked at again each minute while busy).
    let left = -1;
    // (Compressing what was saved goes on in it first: minutes for a big VOD.)
    const compressing = () =>
      pop.evaluate(async () => {
        const s = await chrome.storage.session.get({ compressTab: null, compressUntil: 0 });
        return s.compressTab !== null && s.compressUntil > Date.now();
      });
    let compressedS = 0;
    for (let i = 0, idle = 0; i < 480 && idle < 90 && left !== 0; i++) {
      left = await workTabs();
      if (!left) break;
      if (await compressing()) {
        compressedS++;
        idle = 0;
      } else idle++;
      await t.sleep(1000);
    }
    console.log(
      `      (seen compressing in that tab for ${compressedS} s${left ? `, still compressing: ${await compressing()}` : ''})`,
    );
    t.ok(left === 0, `the background tab closed after the run (${left} left)`);
    // A leftover work tab (as a browser restart restores it) is closed by the
    // next run (nothing new to save), or sooner when the menu asks for a tab.
    const planted = await pop.evaluate(() =>
      chrome.tabs.create({ url: 'https://www.twitch.tv/robots.txt#vod-unmuter-work', active: false }).then((x) => x.id),
    );
    t.ok(planted > 0, 'a leftover background tab is opened');
    await pop.click('#checkNow');
    left = -1;
    for (let i = 0; i < 90 && left !== 0; i++) {
      await t.sleep(1000);
      left = await workTabs();
    }
    t.ok(left === 0, `the next run (nothing new to save) closed it (${left} left)`);
  },
};
