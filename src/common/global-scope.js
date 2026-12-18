// Library: the hook and the storage worker.
//
// Where the code runs: the page's `window`, or `self` in a worker (Twitch's
// player worker, the storage worker), or one handed in as
// globalThis.__vuScope, to run the modules in Node.
export const scope = globalThis.__vuScope || globalThis;
