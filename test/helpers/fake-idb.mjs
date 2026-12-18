// A small in-memory IndexedDB: only what src/hook/saved-audio/*.js uses. Requests
// succeed asynchronously, a transaction completes once no request is left,
// and values are structured-cloned like the real thing.
// `quotaBytes`: a put that would go over it fails with QuotaExceededError.
export class FakeKeyRange {
  constructor(lower, upper) {
    this.lower = lower;
    this.upper = upper;
  }
  static bound(lower, upper) {
    return new FakeKeyRange(lower, upper);
  }
  includes(k) {
    return k >= this.lower && k <= this.upper;
  }
}

const sizeOf = (v) => (v && (v.data || v.packets) ? (v.data || v.packets).byteLength : 0);

export function createFakeIndexedDB({ quotaBytes = Infinity } = {}) {
  const dbs = new Map(); // name -> { version, stores: Map(name -> { keyPath, rows: Map }) }
  const fake = {
    dbs,
    quotaBytes,
    deleteDatabase(name) {
      dbs.delete(name);
      return {};
    },
    open(name, version) {
      const req = {};
      setImmediate(() => {
        let db = dbs.get(name);
        const oldVersion = db ? db.version : 0;
        if (!db) {
          db = { version: version || 1, stores: new Map() };
          dbs.set(name, db);
        }
        if (version && version < oldVersion) {
          req.error = Object.assign(new Error('VersionError'), { name: 'VersionError' });
          if (req.onerror) req.onerror();
          return;
        }
        if (version) db.version = Math.max(db.version, version);
        req.result = connection(db);
        req.transaction = { objectStore: (n) => schema(db.stores.get(n)) }; // the upgrade's transaction: schema changes only
        if (db.version > oldVersion && req.onupgradeneeded) req.onupgradeneeded({ oldVersion, newVersion: db.version });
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

  const schema = (store) => ({
    indexNames: { contains: (n) => !!(store.indexes && store.indexes.has(n)) },
    createIndex(name, keyPath) {
      (store.indexes || (store.indexes = new Map())).set(name, keyPath);
    },
  });

  function connection(db) {
    return {
      get objectStoreNames() {
        const names = [...db.stores.keys()];
        return Object.assign(names, { contains: (n) => db.stores.has(n) });
      },
      deleteObjectStore(name) {
        db.stores.delete(name);
      },
      createObjectStore(name, opts = {}) {
        db.stores.set(name, { keyPath: opts.keyPath, autoIncrement: !!opts.autoIncrement, next: 1, rows: new Map() });
        return schema(db.stores.get(name));
      },
      close() {},
      transaction(names, mode) {
        return transaction(db, [].concat(names), mode);
      },
    };
  }

  function transaction(db, names, mode) {
    let pending = 0,
      done = false;
    const tx = { error: null };
    const finishLater = () =>
      setImmediate(() => {
        if (done || pending) return;
        done = true;
        if (tx.error) {
          if (tx.onerror) tx.onerror();
        } else if (tx.oncomplete) tx.oncomplete();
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
      const write = () => {
        if (mode !== 'readwrite') throw new Error('read-only transaction');
      };
      // Keys in IndexedDB order (numbers by value, like the real thing).
      const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      const matches = (q) =>
        [...store.rows.keys()]
          .sort(order)
          .filter((k) => (q instanceof FakeKeyRange ? q.includes(k) : q == null || k === q));
      return {
        get: (k) => request(() => (store.rows.has(k) ? structuredClone(store.rows.get(k)) : undefined)),
        getKey: (k) => request(() => (store.rows.has(k) ? k : undefined)),
        getAll: (q) => request(() => matches(q).map((k) => structuredClone(store.rows.get(k)))),
        getAllKeys: (q) => request(() => matches(q)),
        put: (value, key) =>
          request(() => {
            write();
            const k = store.keyPath ? value[store.keyPath] : key;
            const before = store.rows.has(k) ? sizeOf(store.rows.get(k)) : 0;
            if (usedBytes() - before + sizeOf(value) > fake.quotaBytes) {
              const e = new Error('quota exceeded');
              e.name = 'QuotaExceededError';
              throw e;
            }
            store.rows.set(k, structuredClone(value));
            return k;
          }),
        // Auto-increment stores (dev/collect/store-worker/dev-db.js): a new key each time.
        add: (value, key) =>
          request(() => {
            write();
            const k = key !== undefined ? key : store.autoIncrement ? store.next++ : value[store.keyPath];
            if (store.rows.has(k)) throw Object.assign(new Error('key exists'), { name: 'ConstraintError' });
            store.rows.set(k, structuredClone(value));
            return k;
          }),
        count: (q) => request(() => matches(q).length),
        delete: (q) =>
          request(() => {
            write();
            for (const k of matches(q)) store.rows.delete(k);
          }),
        // An index finds rows by one of their fields, in key order.
        index: (name) => {
          if (!store.indexes || !store.indexes.has(name))
            throw Object.assign(new Error(`no index ${name}`), { name: 'NotFoundError' });
          const found = (v) =>
            [...store.rows.keys()].sort(order).filter((k) => store.rows.get(k)[store.indexes.get(name)] === v);
          return {
            getAll: (v) => request(() => found(v).map((k) => structuredClone(store.rows.get(k)))),
            getAllKeys: (v) => request(() => found(v)),
          };
        },
        clear: () =>
          request(() => {
            write();
            store.rows.clear();
          }),
        openCursor: (q, direction) => {
          const keys = matches(q);
          if (direction === 'prev') keys.reverse();
          let at = 0;
          const req = {};
          const step = () =>
            request(() => {
              if (at >= keys.length) return null;
              const key = keys[at++];
              return {
                key,
                value: structuredClone(store.rows.get(key)),
                delete() {
                  write();
                  store.rows.delete(key);
                },
                continue() {
                  step();
                },
              };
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
