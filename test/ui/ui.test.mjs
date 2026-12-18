// src/ui/*.js and src/pages/page-parts/channel-input.js: UI formatting, explanations,
// auto-skipping still-muted stretches, and the bundled dist/ui.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildBundles } from '../../tools/build.mjs';
import { uiSandboxCheck } from '../../tools/verify-bundles.mjs';
import { applyUiSettings, ui } from '../../src/ui/ui-state.js';
import { browserName } from '../../src/ui/diagnostics.js';
import {
  checkingText,
  explainSource,
  mainReason,
  reasonText,
  savedCopyText,
  unreachableMessage,
  verdictLines,
} from '../../src/ui/explanations.js';
import { findMutedRangeToSkip, maybeSkipMuted } from '../../src/ui/skip-muted.js';
import { dotColor, renderBadge } from '../../src/ui/counter-panel.js';
import { parseChannelLogin } from '../../src/pages/page-parts/channel-input.js';
import { cleanVodTitle, currentVodId } from '../../src/ui/twitch-page.js';

test('the bundled ui.js is a plain script that boots in the page sandbox', async () => {
  const { 'ui.js': code, inputs } = await buildBundles();
  for (const m of [
    'ui/twitch-page.js',
    'ui/ui-state.js',
    'ui/diagnostics.js',
    'ui/explanations.js',
    'ui/counter-panel.js',
    'ui/seekbar.js',
  ]) {
    assert.ok(inputs.ui.includes(`src/${m}`), m);
  }
  assert.doesNotThrow(() => new vm.Script(code));
  assert.ok(!/^\s*(import|export)\b/m.test(code), 'no import/export left');
  const page = await uiSandboxCheck(code, { timers: true }); // the diagnostic report waits for replies

  // SPA navigation where all muted parts are already cached in IndexedDB:
  // the player worker's 0.0 s result arrives before setInterval(updateUi) ticks,
  // and must not be wiped out by syncVodId() inside updateUi().
  page.global.location.pathname = '/videos/2940013635';
  const sendToUi = (data) => {
    for (const ch of page.rec.channels) for (const fn of ch.listeners) fn({ data });
  };
  sendToUi({
    type: 'result',
    vodId: '2940013635',
    quality: 'Source',
    restored: 0,
    muted: 55,
    reasons: { gone: 55 },
    total: 3600,
    ranges: [],
  });
  // A stale message from an earlier VOD's worker is ignored.
  sendToUi({
    type: 'result',
    vodId: '2938655753',
    quality: 'Source',
    restored: 60,
    muted: 408,
    reasons: { gone: 348 },
    total: 37936,
    ranges: [],
  });
  assert.ok(
    page.rec.posted.some((m) => m.type === 'hello' && m.vodId === '2940013635'),
    'UI re-requests state for the new VOD',
  );
  const diag = await page.global.__vodUnmuterDiag();
  assert.match(diag.text, /Page: www\.twitch\.tv · VOD 2940013635/);
  assert.match(diag.text, /Result: Source · 0\/55 unmuted · gone 55/);
});

test('currentVodId and cleanVodTitle parse Twitch VOD URLs and page titles', () => {
  assert.equal(currentVodId({ pathname: '/videos/2937494566', search: '' }), '2937494566');
  assert.equal(currentVodId({ pathname: '/squeezie/video/12345', search: '' }), '12345');
  assert.equal(currentVodId({ pathname: '/', search: '?video=v987654&parent=localhost' }), '987654');
  assert.equal(currentVodId({ pathname: '/directory', search: '' }), null);

  assert.equal(cleanVodTitle('Soirée Horreur - squeezie - Twitch'), 'Soirée Horreur - squeezie');
  assert.equal(cleanVodTitle('Twitch'), '');
  assert.equal(cleanVodTitle(''), '');
});

test('browserName names the browser and system from the user agent', () => {
  assert.equal(
    browserName('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15) Gecko/20100101 Firefox/140.0'),
    'Firefox 140 (macOS)',
  );
  assert.equal(
    browserName('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0.0.0 Edg/142.0.0.0'),
    'Edge 142 (Windows)',
  );
});

test('reasonText, verdictLines, explainSource, checkingText and savedCopyText', () => {
  const st = {
    quality: 'Source',
    channel: 'squeezie',
    endedAt: Date.now() - 48 * 36e5,
    checkedQualities: ['Source', '720p60'],
    sampleSize: 24,
    reasons: { gone: 10, skipped: 5, network: 2 },
    save: { enabled: true, mode: 'whole' },
  };
  assert.match(reasonText('gone', st), /deleted the original sound here in every quality \(checked: Source, 720p60\)/);
  assert.match(reasonText('skipped', st), /none of 24 parts/);
  assert.match(reasonText('network', st), /checked again automatically/);
  assert.equal(mainReason({ reasons: { network: 1, gone: 4 } }), 'gone');

  const lines = verdictLines(st);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].tone, 'wait');
  assert.equal(lines[1].tone, 'bad');
  assert.equal(lines[1].suggest, 'squeezie');

  assert.equal(explainSource({ kind: 'original', quality: 'Source' }, st).name, 'Original Source file');
  assert.equal(explainSource({ kind: 'other', quality: 'audio_only' }, st).name, 'Sound from the audio-only version');
  assert.match(explainSource({ kind: 'other', quality: '360p30' }, st).name, /lower sound quality/);

  assert.match(
    checkingText({ done: 6, muted: 20, found: 3 }, { size: 6, done: 6, found: 3 }),
    /Early estimate: about 50%/,
  );
  assert.match(
    checkingText({ done: 6, muted: 20, found: 0 }, { size: 6, done: 6, found: 0 }),
    /original sound looks deleted/,
  );

  assert.equal(savedCopyText({ segments: 4, saved: 4 }, st), 'yes');
  assert.equal(
    savedCopyText({ segments: 4, saved: 2, removedBehind: 2 }, st),
    '2 of 4 segments, 2 removed (behind where you are)',
  );
  assert.equal(savedCopyText({ segments: 4, saved: 0, removedWatched: 4 }, st), 'removed after you watched it');
  assert.equal(
    savedCopyText({ kind: 'pending', segments: 4, saved: 0 }, st),
    null,
    'unchecked pending range does not claim Saved copy: none',
  );
  assert.match(
    unreachableMessage(true),
    /player, but it has not identified muted parts.*playlist format may have changed/i,
  );
  assert.match(
    unreachableMessage(false),
    /couldn't reach Twitch's player.*another extension may be starting the player/i,
  );
});

test('findMutedRangeToSkip and maybeSkipMuted jump past confirmed still-muted stretches', () => {
  const ranges = [
    { start: 10, end: 30, restored: true, kind: 'ok' },
    { start: 40, end: 60, restored: false, kind: 'wait' }, // network retry pending: don't skip
    { start: 70, end: 90, restored: false, kind: 'pending' }, // still checking: don't skip
    { start: 100, end: 130, restored: false, kind: 'no' }, // confirmed deleted: skip!
  ];
  assert.equal(findMutedRangeToSkip(ranges, 15, -1), null, 'restored range is not skipped');
  assert.equal(findMutedRangeToSkip(ranges, 45, -1), null, 'waiting-for-retry range is not skipped');
  assert.equal(findMutedRangeToSkip(ranges, 75, -1), null, 'pending range is not skipped');
  assert.equal(findMutedRangeToSkip(ranges, 105, -1), ranges[3], 'confirmed muted range is skipped');
  assert.equal(findMutedRangeToSkip(ranges, 105, 100), null, 'already skipped once: do not loop');

  ui.state = { type: 'result', ranges };
  ui.lastSkippedStart = -1;
  ui.manualSeekUntil = 0;
  const video = { paused: false, currentTime: 102 };
  applyUiSettings({ skipMuted: false });
  assert.equal(maybeSkipMuted(video), false, 'setting is off');
  assert.equal(video.currentTime, 102);

  applyUiSettings({ skipMuted: true });
  assert.equal(maybeSkipMuted(video), true, 'setting is on: jumps to the end of the muted stretch');
  assert.equal(video.currentTime, 130);
  assert.equal(ui.lastSkippedStart, 100);

  // If the user manually seeks back inside the range right after clicking a row,
  // manualSeekUntil prevents fighting their seek.
  video.currentTime = 110;
  ui.lastSkippedStart = -1;
  ui.manualSeekUntil = Date.now() + 3000;
  assert.equal(maybeSkipMuted(video), false, 'respects manual seek cooldown');
  // During live checking ('checking'), confirmed 'no' stretches already skip,
  // unless an immediately adjacent stretch at r.end is still 'pending'.
  ui.manualSeekUntil = 0;
  ui.state = {
    type: 'checking',
    ranges: [
      { start: 10, end: 20, restored: false, kind: 'no' },
      { start: 20, end: 30, restored: false, kind: 'pending' },
      { start: 50, end: 70, restored: false, kind: 'no' },
    ],
  };
  applyUiSettings({ skipMuted: true });
  ui.lastSkippedStart = -1;
  video.currentTime = 12;
  assert.equal(maybeSkipMuted(video), false, 'waits while contiguous range at 20s is still pending');
  video.currentTime = 52;
  assert.equal(maybeSkipMuted(video), true, 'skips standalone confirmed muted range during checking');
  assert.equal(video.currentTime, 70);
  applyUiSettings({ skipMuted: false });
});

test('parseChannelLogin', () => {
  globalThis.window = globalThis;
  globalThis.top = globalThis;

  assert.equal(parseChannelLogin('Squeezie'), 'squeezie');
  assert.equal(parseChannelLogin('@WankilStudio'), 'wankilstudio');
  assert.equal(parseChannelLogin('https://www.twitch.tv/Kamet0/videos'), 'kamet0');
  assert.equal(parseChannelLogin('!not a channel!'), null);
});

test('renderBadge keeps .vu-btn and .vu-spin mounted across checking progress ticks so the spin animation never resets', () => {
  class MiniNode {
    constructor(tag) {
      this.tagName = String(tag || '').toUpperCase();
      this.children = [];
      this.className = '';
      this.style = { cssText: '' };
      this.attrs = {};
      this.textContent = '';
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    addEventListener() {}
    append(...nodes) {
      for (const n of nodes)
        if (n instanceof MiniNode) this.children.push(n);
        else {
          const t = new MiniNode('#text');
          t.textContent = String(n);
          this.children.push(t);
        }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      for (const c of this.children) {
        if (
          cls &&
          String(c.className || '')
            .split(/\s+/)
            .includes(cls)
        )
          return c;
        if (c.querySelector) {
          const found = c.querySelector(sel);
          if (found) return found;
        }
      }
      return null;
    }
  }
  globalThis.Node = MiniNode;
  globalThis.document = {
    createElement: (t) => new MiniNode(t),
    createElementNS: (_, t) => new MiniNode(t),
    createTextNode: (t) => {
      const n = new MiniNode('#text');
      n.textContent = String(t);
      return n;
    },
  };
  ui.badge = new MiniNode('div');
  ui.state = {
    type: 'checking',
    done: 10,
    muted: 100,
    found: 5,
    restored: 5,
    mutedSeconds: 1000,
    restoredSeconds: 50,
    ranges: [],
  };
  ui.version = 1;
  renderBadge();
  const btn1 = ui.badge.querySelector('.vu-btn');
  const spin1 = ui.badge.querySelector('.vu-spin');
  assert.ok(btn1 && spin1, 'initial checking button and spinner created');
  assert.equal(ui.badge.querySelector('.vu-pct').children[0].textContent, '10%');

  // Next 250 ms tick: 29% done. The exact same button and spinner nodes must stay mounted.
  ui.state = Object.assign({}, ui.state, { done: 29 });
  ui.version = 2;
  renderBadge();
  assert.equal(ui.badge.querySelector('.vu-btn'), btn1, 'button was not detached/recreated');
  assert.equal(ui.badge.querySelector('.vu-spin'), spin1, 'spinner was not detached/recreated');
  assert.equal(ui.badge.querySelector('.vu-pct').textContent, '29%', 'percentage text updated in place');
});

test("a part's dot turns purple once all of it is saved, even while it plays from Twitch's original", () => {
  const r = { kind: 'ok', restored: true, segments: 18, saved: 0, sources: [{ kind: 'original', segments: 18 }] };
  assert.equal(dotColor(r), '#22c55e');
  assert.equal(dotColor({ ...r, saved: 17 }), '#22c55e', 'not all of it yet');
  assert.equal(dotColor({ ...r, saved: 18 }), '#a970ff');
  assert.equal(dotColor({ ...r, sources: [{ kind: 'saved', segments: 18 }] }), '#a970ff', 'plays from the saved copy');
  assert.equal(dotColor({ ...r, kind: 'no', restored: false, sources: [] }), '#e84848');
});
