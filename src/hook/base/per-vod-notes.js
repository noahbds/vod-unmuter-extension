// Hook module (page and player worker): see src/hook/hook-core.js. Pure:
// notes kept per VOD, without growing for ever.

// Keeps a Set or Map of per-VOD notes from growing for ever (a long session
// opens many VODs): the oldest entries go first.
export function capSize(c, max = 50) {
  while (c.size > max) c.delete(c.keys().next().value);
}
// A VOD's entry `key` in `map` (vodBase -> Map), made with `fresh()` the
// first time. At most 50 VODs: the first one seen goes first.
export function perVod(map, job, key, fresh) {
  let v = map.get(job.vodBase);
  if (!v) { v = new Map(); map.set(job.vodBase, v); capSize(map); }
  if (!v.has(key)) v.set(key, fresh());
  return v.get(key);
}
