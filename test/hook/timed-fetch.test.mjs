// src/hook/base/timed-fetch.js and its users: a connection that stops
// answering is given up on, a slow one isn't.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupHookEnv, src } from '../helpers/env.mjs';

let answer; // (url, init) => Response or promise
const asked = [];
setupHookEnv({
  page: true,
  fetch: (url, init) => {
    asked.push(url);
    return answer(url, init);
  },
});
const { readBody, stall, timedFetch } = await import(src('hook/base/timed-fetch.js'));
const probe = {
  ...(await import(src('hook/recovery/request-limits.js'))),
  ...(await import(src('hook/recovery/quality-order.js'))),
  ...(await import(src('hook/recovery/sound-sources.js'))),
};
stall.ms = 60;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A body sent in chunks, `gap` ms apart; `stuckAt`: never continues from there.
const body = (chunks, gap, stuckAt = Infinity) =>
  new ReadableStream({
    async start(c) {
      for (let i = 0; i < chunks.length; i++) {
        if (i >= stuckAt) return;
        await wait(gap);
        c.enqueue(chunks[i]);
      }
      c.close();
    },
  });
const bytes = (n, v) => new Uint8Array(n).fill(v);

test('no answer: aborted and rejected, even by a fetch that ignores the abort', async () => {
  let signal;
  answer = (_u, init) => {
    signal = init.signal;
    return new Promise(() => {});
  };
  await assert.rejects(timedFetch('https://x/1.ts'), /no answer for 0\.06 s/);
  assert.ok(signal.aborted);
});

test('a body slower than the limit in all, but never silent that long, comes whole', async () => {
  const parts = [bytes(50000, 1), bytes(50000, 2), bytes(50000, 3), bytes(7, 4), bytes(9, 5)];
  for (const headers of [{}, { 'content-length': '150016' }, { 'content-length': '10' }]) {
    answer = () => new Response(body(parts, 30), { headers });
    const got = await readBody(await timedFetch('https://x/2.ts'));
    assert.deepEqual(Buffer.from(got), Buffer.concat(parts));
  }
  answer = () => new Response('');
  assert.equal((await readBody(await timedFetch('https://x/2.ts'))).length, 0);
});

test('a body that stops coming: given up on, and downloaded once more', async () => {
  let n = 0;
  answer = () => new Response(body([bytes(10, 1), bytes(10, 2)], 1, n++ ? Infinity : 1));
  const got = await probe.downloadPatient(probe.saveLimited, 'https://x/3.ts', {}, 'save');
  assert.equal(n, 2);
  assert.equal(got.bytes.length, 20);
  answer = () => new Response(body([bytes(10, 1), bytes(10, 2)], 1, 1));
  await assert.rejects(probe.downloadPatient(probe.saveLimited, 'https://x/4.ts', {}, 'save'), /no new data/);
  answer = () => new Response('', { status: 403 });
  assert.equal((await probe.downloadPatient(probe.saveLimited, 'https://x/5.ts', {}, 'save')).bytes, null);
});

test('a check that gets no answer ends as "unknown", not "deleted"', async () => {
  asked.length = 0;
  answer = () => new Promise(() => {});
  assert.equal(await probe.probe('https://x/6.ts'), null);
  assert.equal(asked.length, 3, 'asked 3 times');
});
