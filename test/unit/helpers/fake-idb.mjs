// A small in-memory IndexedDB: only what src/storage/*.js uses. Requests
// succeed asynchronously, a transaction completes once no request is left,
// and values are structured-cloned like the real thing.
// `quotaBytes`: a put that would go over it fails with QuotaExceededError.
export class FakeKeyRange {
  constructor(lower, upper) { this.lower = lower; this.upper = upper; }
  static bound(lower, upper) { return new FakeKeyRange(lower, upper); }
  includes(k) { return k >= this.lower && k <= this.upper; }
}

const sizeOf = (v) => (v && (v.data || v.packets) ? (v.data || v.packets).byteLength : 0);

export function createFakeIndexedDB({ quotaBytes = Infinity } = {}) {
  const dbs = new Map(); // name -> { version, stores: Map(name -> { keyPath, rows: Map }) }
  const fake = {
    dbs,
    quotaBytes,
    open(name, version) {
      const req = {};
      setImmediate(() => {
        let db = dbs.get(name);
        const fresh = !db;
        if (fresh) { db = { version, stores: new Map() }; dbs.set(name, db); }
        req.result = connection(db);
        if (fresh && req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
  const usedBytes = () => {
    let n = 0;
    for (const db of dbs.values()) for (const s of db.stores.values()) for (const v of s.rows.values()) n += sizeOf(v);
    return n;
  };

  function connection(db) {
    return {
      createObjectStore(name, opts = {}) { db.stores.set(name, { keyPath: opts.keyPath, rows: new Map() }); },
      transaction(names, mode) { return transaction(db, [].concat(names), mode); },
    };
  }

  function transaction(db, names, mode) {
    let pending = 0, done = false;
    const tx = { error: null };
    const finishLater = () => setImmediate(() => {
      if (done || pending) return;
      done = true;
      if (tx.error) { if (tx.onerror) tx.onerror(); } else if (tx.oncomplete) tx.oncomplete();
    });
    const request = (work, req = {}) => {
      pending++;
      queueMicrotask(() => {
        try {
          req.result = work();
          if (req.onsuccess) req.onsuccess();
        } catch (e) {
          tx.error = e;
        }
        pending--;
        finishLater();
      });
      return req;
    };
    finishLater(); // a transaction with no request completes too
    tx.objectStore = (name) => {
      if (!names.includes(name)) throw new Error(`store ${name} not in this transaction`);
      const store = db.stores.get(name);
      const write = () => { if (mode !== 'readwrite') throw new Error('read-only transaction'); };
      const matches = (q) => [...store.rows.keys()].sort().filter((k) => (q instanceof FakeKeyRange ? q.includes(k) : q === undefined || k === q));
      return {
        get: (k) => request(() => (store.rows.has(k) ? structuredClone(store.rows.get(k)) : undefined)),
        getKey: (k) => request(() => (store.rows.has(k) ? k : undefined)),
        getAll: (q) => request(() => matches(q).map((k) => structuredClone(store.rows.get(k)))),
        getAllKeys: (q) => request(() => matches(q)),
        put: (value, key) => request(() => {
          write();
          const k = store.keyPath ? value[store.keyPath] : key;
          const before = store.rows.has(k) ? sizeOf(store.rows.get(k)) : 0;
          if (usedBytes() - before + sizeOf(value) > fake.quotaBytes) {
            const e = new Error('quota exceeded'); e.name = 'QuotaExceededError'; throw e;
          }
          store.rows.set(k, structuredClone(value));
          return k;
        }),
        delete: (q) => request(() => { write(); for (const k of matches(q)) store.rows.delete(k); }),
        clear: () => request(() => { write(); store.rows.clear(); }),
        openCursor: () => {
          const keys = [...store.rows.keys()].sort();
          let at = 0;
          const req = {};
          const step = () => request(() => {
            if (at >= keys.length) return null;
            const key = keys[at++];
            return { key, value: structuredClone(store.rows.get(key)), delete() { write(); store.rows.delete(key); }, continue() { step(); } };
          }, req);
          step();
          return req;
        },
      };
    };
    return tx;
  }
  return fake;
}
