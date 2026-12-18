import test from 'node:test';
import assert from 'node:assert/strict';
import { ssaiBad, ssaiCancelled } from '../../src/dev/analysis/signals.js';

test('an SSAI bypass the player called off is not a failure; a real one still is', () => {
  const old = { kind: 'master', outcome: 'fallback', error: 'Request cancelled' };
  const now = { kind: 'master', outcome: 'cancelled', error: 'AbortError' };
  const real = { kind: 'master', outcome: 'fallback', status: 403 };
  const unb = { kind: 'media', outcome: 'unbypassed' };
  assert.equal(ssaiCancelled(old), true);
  assert.equal(ssaiBad(old), false);
  assert.equal(ssaiBad(now), false);
  assert.equal(ssaiBad(real), true);
  assert.equal(ssaiBad(unb), true);
  assert.equal(ssaiBad({ outcome: 'switched' }), false);
});
