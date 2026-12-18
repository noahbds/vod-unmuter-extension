// src/ui/full-pages/work-page.js: what the extension's own tab says about finished VODs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The build inlines the logo; Node only needs something to import.
registerHooks({
  load: (url, ctx, next) =>
    url.endsWith('.png') ? { format: 'module', source: 'export default ""', shortCircuit: true } : next(url, ctx),
});
const { outcome, resultRows, savedTotals } = await import('../../src/ui/full-pages/work-page.js');

test("a VOD's outcome: all saved, partly saved, nothing left, failed", () => {
  assert.deepEqual(outcome({ ok: true, muted: 10, restorable: 8, saved: 8, bytes: 2e6 }), {
    what: '8 parts saved · 2.0 MB',
    cls: 'ok',
    why: '2 already deleted by Twitch',
  });
  assert.deepEqual(outcome({ ok: true, muted: 8, restorable: 8, saved: 0, limitReached: true }), {
    what: '0 of 8 parts saved',
    cls: 'part',
    why: 'storage limit reached',
  });
  assert.equal(outcome({ ok: true, muted: 8, restorable: 0 }).quiet, true);
  assert.equal(outcome({ ok: false, error: 'This VOD is subscriber-only' }).what, 'subscriber-only');
  assert.equal(outcome({ ok: false, error: 'Twitch answered 500' }).cls, 'bad');
});

test('VODs with nothing to do are one row per channel and reason, after the others', () => {
  const gone = (vodId, channel) => ({
    vod: { vodId, channel, title: 'Same title', streamedAt: 1.7e12 + vodId * 864e5 },
    result: { ok: true, muted: 5, restorable: 0 },
  });
  const finished = [
    {
      vod: { vodId: 9, channel: 'a', title: 'Saved one' },
      result: { ok: true, muted: 3, restorable: 3, saved: 3, bytes: 1e6 },
    },
    gone(1, 'b'),
    gone(2, 'b'),
    gone(3, 'c'),
  ];
  const rows = resultRows(finished);
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Saved one', 'Same title', 'b · 2 VODs'],
  );
  assert.equal(rows[2].what, 'already deleted by Twitch');
  assert.deepEqual(savedTotals(finished), { parts: 3, bytes: 1e6, vods: 1 });
});
