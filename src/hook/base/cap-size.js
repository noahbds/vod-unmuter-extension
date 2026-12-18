// Hook module (page and player worker): see src/hook/hook-core.js. Pure.

// Keeps a Set or Map of per-VOD notes from growing for ever (a long session
// opens many VODs): the oldest entries go first.
export function capSize(c, max = 50) {
  while (c.size > max) c.delete(c.keys().next().value);
}
