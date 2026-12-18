// Exports kept in this browser (the extension's own IndexedDB): the ones
// opened, for the next time the Dev page is, and the automatic ones
// (src/dev/collect/background/background-export.js). Used by the Dev page and the background.
// { id, name, at, size, kind: 'opened' | 'auto', why, open (shown in the page) , zip: Uint8Array }
const NAME = 'vod-unmuter-dev-exports', KEPT = { auto: 5, opened: 20 };
let opening = null;
function db() {
  if (!opening) opening = new Promise((ok, no) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('about', { keyPath: 'id' }); r.result.createObjectStore('zip'); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { opening = null; no(r.error); };
  });
  return opening;
}
async function run(mode, work) {
  const t = (await db()).transaction(['about', 'zip'], mode);
  const done = new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error || new Error('not kept')); });
  const r = work(t.objectStore('about'), t.objectStore('zip'));
  await done;
  return r && 'result' in r ? r.result : undefined;
}
export const listKept = async () => ((await run('readonly', (a) => a.getAll())) || []).sort((x, y) => y.at - x.at);
export const zipOf = (id) => run('readonly', (a, z) => z.get(id));
export const forget = (id) => run('readwrite', (a, z) => { a.delete(id); z.delete(id); });
export const clearKept = () => run('readwrite', (a, z) => { a.clear(); z.clear(); });
export const setOpen = async (id, open) => { const x = (await listKept()).find((e) => e.id === id); if (x) await run('readwrite', (a) => { a.put(Object.assign(x, { open })); }); };
// Adds one; the same name again replaces it. The oldest of its kind go.
export async function keep({ name, zip, kind, why = '', open = false, at = Date.now() }) {
  const id = `${kind} ${name}`;
  await run('readwrite', (a, z) => { a.put({ id, name, at, size: zip.length, kind, why, open }); z.put(zip, id); });
  for (const x of (await listKept()).filter((e) => e.kind === kind).slice(KEPT[kind])) await forget(x.id);
  return id;
}
