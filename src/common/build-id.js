// Which build this code is from: "2.2.1+1a2b3c4d" (the version, and a hash of
// the sources; set by build.mjs). An update leaves the Twitch tabs already
// open with the page code they loaded: the background compares the page's
// build with its own (background/work-tab.js) before it works in a tab.
/* global __VU_BUILD__ */
export const BUILD = typeof __VU_BUILD__ === 'string' ? __VU_BUILD__ : '';
