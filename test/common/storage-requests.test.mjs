// src/common/storage-requests.js: the lists name real requests of the storage worker.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CHANGES, LONG, WITH_PROGRESS } from '../../src/common/storage-requests.js';
import { storeApi } from '../../src/store-worker/store-requests.js';

test('every request in the lists is one the storage worker answers', () => {
  for (const [name, list] of Object.entries({ CHANGES, LONG, WITH_PROGRESS })) {
    for (const fn of list) assert.ok(Object.prototype.hasOwnProperty.call(storeApi, fn), `${name}: ${fn}`);
  }
  for (const fn of WITH_PROGRESS) assert.ok(LONG.has(fn), `${fn} has no time limit`);
});
