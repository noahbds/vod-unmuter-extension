// Playing a part doesn't ask for files its check passed over (passedOver).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src } from '../helpers/env.mjs';

setupHookEnv({ page: false, fetch: async () => new Response('', { status: 404 }) });
const { DEAD_AFTER, noteDead } = await import(src('hook/recovery/refused-kinds.js'));
const { passedOver } = await import(src('hook/recovery/sound-sources.js'));

const KIND = '360p30/.ts';
const jobWith = (refusals) => {
  const job = { vodBase: `https://x/${Math.random()}/`, dir: 'chunked' };
  for (let i = 0; i < refusals; i++) noteDead(job, KIND, false);
  return job;
};

test('a settled part: a kind always refused is not asked for, until one is found', () => {
  const job = jobWith(DEAD_AFTER);
  assert.equal(passedOver({ job, source: null }, KIND), true, 'deleted');
  assert.equal(passedOver({ job, source: '720p60/.ts' }, KIND), true, 'found in another quality');
  assert.equal(passedOver({ job, source: KIND }, KIND), false, 'its own source');
  noteDead(job, KIND, true);
  assert.equal(passedOver({ job, source: null }, KIND), false, 'found since for another part');
  assert.equal(passedOver({ job: jobWith(DEAD_AFTER - 1), source: null }, KIND), false, 'not refused enough');
});

test('a part the check did not settle is asked about in full', () => {
  const job = jobWith(DEAD_AFTER);
  for (const seg of [{ source: undefined }, { source: null, unknown: true }, { source: null, skippedCheck: true }])
    assert.equal(passedOver({ job, ...seg }, KIND), false, JSON.stringify(seg));
});
