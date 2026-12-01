// Hook module (page and player worker).
//
// Where the hook runs: the page's `window`, or `self` in Twitch's player
// worker. The unit tests run the modules in Node and hand them a fake one.
export const scope = globalThis.__vuTestScope || globalThis;
