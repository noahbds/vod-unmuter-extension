// Library (every bundle may use it).

/** Resolves after `ms` milliseconds. */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs `task` on every item, at most `max` at once. Resolves when all are done. */
export async function inParallel(items, max, task) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await task(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(max, items.length) }, worker));
}
