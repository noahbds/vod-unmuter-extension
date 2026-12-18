// src/store-worker/database.js: version 4. A database 1.x left behind is emptied (it isn't
// read anymore), with its separate "vod-unmuter-gone"; 2.x's version 3 keeps
// everything but the unused `meta` store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeIndexedDB } from '../helpers/fake-idb.mjs';
import { setupHookEnv, src } from '../helpers/env.mjs';

const idb = createFakeIndexedDB();
setupHookEnv({ page: true, idb });
let n = 0;
// A fresh copy of database.js (its own connection), as a new tab would have.
const freshDb = () => import(src('store-worker/database.js') + '?copy' + ++n);
const row = (store) => [...idb.dbs.get('vod-unmuter').stores.get(store).rows.entries()];
function make(name, version, stores) {
  const s = new Map();
  for (const [store, rows] of Object.entries(stores))
    s.set(store, { keyPath: undefined, next: 1, rows: new Map(rows) });
  idb.dbs.set(name, { version, stores: s });
}

test('a database 1.x left is emptied, and its "vod-unmuter-gone" deleted', async () => {
  make('vod-unmuter', 1, {
    audio: [['v|4', { type: 15, pts: 0, packets: new Uint8Array(188) }]],
    vods: [['v', { vod: 'v', segments: 1, bytes: 188 }]],
  });
  make('vod-unmuter-gone', 1, { gone: [['v', { vod: 'v', files: {} }]] });
  assert.ok(await (await freshDb()).openDb());
  const db = idb.dbs.get('vod-unmuter');
  assert.equal(db.version, 4);
  assert.deepEqual([...db.stores.keys()].sort(), ['audio', 'gone', 'parts', 'vods']);
  assert.deepEqual(row('audio'), []);
  assert.deepEqual(row('vods'), []);
  assert.equal(idb.dbs.has('vod-unmuter-gone'), false);
});

test("2.x's version 3 keeps its saves, loses only `meta`", async () => {
  make('vod-unmuter', 3, {
    audio: [['v|4', { fmt: 'aac', data: new Uint8Array(4) }]],
    parts: [['v|4', { bytes: 4 }]],
    vods: [['v', { vod: 'v' }]],
    gone: [],
    meta: [['goneMerged', 1]],
  });
  assert.ok(await (await freshDb()).openDb());
  const db = idb.dbs.get('vod-unmuter');
  assert.equal(db.version, 4);
  assert.deepEqual([...db.stores.keys()].sort(), ['audio', 'gone', 'parts', 'vods']);
  assert.equal(row('audio').length, 1);
  assert.equal(row('parts').length, 1);
  assert.equal(row('vods').length, 1);
});
