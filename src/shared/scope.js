// Hook module (page and player worker).
//
// Where the hook runs: the page's `window`, or `self` in Twitch's player
// worker (or one handed in as globalThis.__vuScope, to run the modules in Node).
export const scope = globalThis.__vuScope || globalThis;
