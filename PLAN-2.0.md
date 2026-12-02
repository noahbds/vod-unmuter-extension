# Twitch VOD Unmuter — v2.0 Refactor Plan

**Target release:** `2.0.0`
**Baseline:** `main` (`1537611`, [manifest.json](manifest.json) `1.7.0`)
**Goal:** same behaviour, cleaner structure. No new features until phases 1–3 land.
Every phase ends with `npm run test:unit`, `npm run build`, and the browser suites (`npm test`) green, and can ship on its own.

**Non-negotiables (kept from 1.x):**
- 100% local, no servers, no telemetry ([PRIVACY.md](PRIVACY.md)).
- Saved audio written by 1.x (IndexedDB records, backup files) stays readable. No storage format changes in this refactor.
- `dist/` output stays unminified.

**Non-negotiable that changes:** "zero dependencies, Node stdlib only". Phase 1 adds `esbuild` as a devDependency (the second one, after `web-ext`). See 1.6 for what that means for AMO review.

---

## Why esbuild first

Most of the "bad structure" comes from [build.mjs](build.mjs), not from the modules. Today:

- `src/hook.js` and `src/ui.js` are templates. Each `// @include x.js` line gets replaced by the module's text with its `import`/`export` lines removed, so **every module shares one function scope**. The imports are only there for show.
- Because of that, `build.mjs` carries about 300 lines of homemade JS tokenizer (`scanJs`, `topLevelDecls`, `usedNames`, `assignedNames`, `verifyModuleGraph`, `checkNoDeadCode`) just to recheck what a real module system enforces for free: no duplicate names, no assigning to an import, every import exists.
- Modules use a free variable `scope` (the argument of `installUnmuteHook`). That only resolves because of the concatenation, and the tests fake it with `globalThis.scope` ([test/unit/helpers/env.mjs](test/unit/helpers/env.mjs)).
- The player worker's copy is made with `installUnmuteHook.toString()`, then the `/* vu:page-only */` region is cut out with a regex. Which modules are page-only is tracked by hand in three places: the markers, `PAGE_ONLY`, and where the `@include` sits.
- The module rules become constraints on how you write code (single-line imports only, no `export { }`, no `export default`), as listed in PLAN-1.6.

With esbuild, each bundle is a real module graph. The page/worker split becomes "which entry imports what", and the tokenizer goes away.

---

## Phase 1 — esbuild migration (no behaviour change)

**Status (branch `v2-esbuild`): implemented.** Differences from the plan below:
- 1.3: no `install()` functions. The build wraps each bundle in a guard, so the modules can keep hooking at import time, as in 1.x. The core lives in `src/hook/core.js`, the tab id in `src/hook/tab.js`.
- 1.5: popup and extension scripts are still copied, not bundled. Bundling them pays off only once they import shared code, so it moves to phase 2.1/2.2. `channel-form.js` stays a `<script>` until then.
- The "dead code" check is gone. A new check fails the build if a module under `src/` ends up in no bundle.
- `test/unit/ui.test.mjs` used to hang (the diagnostic report waits on a timer the sandbox didn't run). It now passes `{ timers: true }` to `uiSandboxCheck`.
- Still failing, before and after: `worker injection handles binary Uint8Array Blobs…` ("player re-sends current VOD result with vodId on UI hello"). This is a behaviour bug or stale test from 1.7, not part of this migration.

### 1.1 New layout: folders say where code runs

Only page-only code moves. Everything the worker also runs stays where it is.

```
src/
  hook/                    entry points of the hook bundles
    worker-entry.js        imports the core, calls install()     -> bundle A (worker + page core)
    page-entry.js          imports the core + src/page/*         -> bundle B (dist/src/hook.js)
  shared/ media/ storage/ recovery/ player/     core: runs in page AND worker (unchanged)
  page/                    page-only (moved here)
    backup.js              (was storage/backup.js)
    auto-save.js           (was recovery/auto-save.js)
    worker-injection.js    (was player/worker-injection.js)
    page-bridge.js         (was messaging/page-bridge.js)
  ui/                      unchanged; ui/entry.js replaces src/ui.js's template
  extension/               background.js, bridge.js (moved from src/)
popup/                     popup.js / welcome.js / channel-form.js become bundle entries
```

The rule "the worker never runs page-only code" is now checked from esbuild's `metafile`: bundle A's inputs must contain nothing under `src/page/` or `src/ui/`. That one check replaces `PAGE_ONLY`, the markers, and `assembleHookPageOnlyNames`.

### 1.2 Replace the free `scope` variable

Add `src/shared/scope.js`:

```js
// The page's window or the player worker's self. Tests can pass in a fake one.
export const scope = globalThis.__vuTestScope || globalThis;
```

Every core module that uses `scope` imports it. `env.mjs` sets `globalThis.__vuTestScope` instead of `globalThis.scope`. Mechanical change, about 10 files (`grep -rn '\bscope\b' src`).

### 1.3 Make "install" explicit and keep the double-load guard

Today the body of `installUnmuteHook` doesn't run if `scope.__vodUnmuterHooked` is set. ES module top-level code can't `return` early, and side effects at import time (`realFetch = scope.fetch`, `new BroadcastChannel`) would run before any guard inside a module. So:

- The **build** wraps each hook bundle's IIFE output:
  `if (!globalThis.__vodUnmuterHooked) { globalThis.__vodUnmuterHooked = true; <bundle> }`
  This keeps the existing guard semantics exactly, including the `MARK` check in [worker-injection.js](src/player/worker-injection.js).
- Modules that patch globals (`fetch` hooking in the player handlers) export an `install()` that the entry calls, instead of patching at import time. `scope.__vodUnmuterDebug = {…}` moves to the entries.

### 1.4 Worker copy = build-time string, not `toString()`

1. Build bundle A (worker) to a string with esbuild's `write: false`.
2. Build bundle B (page) with `define: { __VU_WORKER_HOOK__: JSON.stringify(wrappedA) }`.
3. `page-entry.js` does what [src/hook.js](src/hook.js) does now:
   `hookPlayerWorkers('self.__vodUnmuterTab = ' + JSON.stringify(tab) + ';\n' + __VU_WORKER_HOOK__)`.

The page bundle installs the core in the page too (as now, "in case the player ever runs without a worker"). It imports the same core modules, so there is one copy of the core in bundle B, plus the worker string. The output grows by about the size of the core (roughly 150 KB unminified). That's fine for an extension, but write the number in the changelog.

### 1.5 New `build.mjs` (target: under 250 lines)

Keep:
- the Chrome/Firefox manifest variants, reproducible `zip()`, `checkSources()` (description length, UTF-8 non-characters in html/css/json);
- the sandbox checks (`makeSandbox`, `sandboxCheck`, `uiSandboxCheck`) and the `STORE_API` / `DEBUG_API` lists. Move these to `scripts/verify-bundles.mjs`, which `build.mjs` and the unit tests both import. Update the `workerCode.startsWith(...)` assertions for the new wrapper.

Delete: `scanJs`, `topLevelDecls`, `usedNames`, `assignedNames`, `readModule`, `verifyModuleGraph`, `renderTemplate`, `assembleHook`, `assembleUi`, `assembleHookPageOnlyNames`, the `isHookModule`/`isUiModule` copy filters.

esbuild options (all bundles):
```js
{ bundle: true, format: 'iife', minify: false, target: ['chrome120', 'firefox140'],
  charset: 'ascii',      // escapes non-ASCII, so no more U+FFFF surprises in bundles
  legalComments: 'none', metafile: true, logLevel: 'warning' }
```
Entries: hook worker, hook page, `ui/entry.js`, `extension/background.js`, `extension/bridge.js`, `popup/popup.js`, `popup/welcome.js`. `channel-form.js` becomes an import of both popup entries, so it drops out of the HTML `<script>` tags. Static files (html, css, icons, LICENSE) are still copied.

Dead-code checking: esbuild doesn't fail on unused exports. Drop `checkNoDeadCode` in phase 1 and get it back in phase 4 (`tsc` `noUnusedLocals`), or add `knip` as a devDependency if you want it sooner.

### 1.6 AMO review

esbuild drops ordinary comments, so the Firefox bundle is "generated code" under AMO policy. That means you upload the source when submitting.
- `build.mjs` also writes `dist/twitch-vod-unmuter-source-<version>.zip` (git-tracked files minus `test/`, `art/` and `dist/`).
- Add reviewer build steps to [RELEASE.md](RELEASE.md) and [STORE_LISTING.md](STORE_LISTING.md): `npm ci && npm run build`, Node ≥ 22.
- Optionally turn on `sourcemap: 'linked'` for dev builds only (`node build.mjs --dev`).

### 1.7 Tests

- [test/unit/worker-sandbox.test.mjs](test/unit/worker-sandbox.test.mjs): import from `scripts/verify-bundles.mjs`, and build bundles in memory with the build's exported `buildBundles()` instead of `assembleHook()`.
- [test/unit/modules.test.mjs](test/unit/modules.test.mjs): the "every module loads as an ES module" test now matters for real, so keep it. Update its paths for `src/page/`.
- Tests that `import(src('storage/backup.js'))` and similar: update the paths.
- Add: a metafile test that bundle A has no input under `src/page/` or `src/ui/`.
- Done when: the dist output loads in Chrome and Firefox, all browser suites pass, and `dist/` diffs cleanly in behaviour (same `__vodUnmuter*` globals, same channel messages).

### 1.8 Suggested commit order

The old build can't work halfway through. Once a module imports `scope`, the concatenated copy would declare `scope` twice. So 1.2–1.5 land together: small commits on a `v2-esbuild` branch, merged when everything is green.

1. Add esbuild and `scope.js`; switch the modules and `env.mjs` to it.
2. Move page-only files to `src/page/`.
3. Entries plus `install()` functions.
4. New `build.mjs` and `scripts/verify-bundles.mjs`.
5. Bundle extension and popup scripts.
6. Tests, source zip, docs.

---

## Phase 2 — Shared contracts (possible only after phase 1)

Once background, bridge and popup are bundled, they can import shared code. Today that's impossible, so things get copied.

**Status (branch `v2-esbuild`): 2.1 and 2.3 done, 2.2 waiting for 5.1.**
- Background, bridge and popup scripts are now bundled (`src/extension/`, `popup/*.js` as ES modules). `channel-form.js` is imported instead of loaded as a `<script>`.
- `src/common/settings.js` (`DEFAULTS`, `SETTING_KEYS`, `defaultSettings()`) replaces the 5 copies. The "defaults agree" test is gone.
- `src/common/twitch.js` `gql()` replaces 4 hand-written GQL calls and 3 copies of the client id.
- `src/common/dom.js` (`h`, `mb`) replaces the popup's `el()`/`mb()`. `src/common/log-style.js` holds the badge CSS (logger, bridge, background). `src/media/aac-config.js` (`pickAacConfig`, `canEncodeAac`) replaces the popup's own AAC check.
- The `ago` formatters were left alone: popup ("5 min ago") and UI ("3 hours ago") say different things on purpose.
- Net line count is about even. The new shared files have header comments, and the deleted copies were short. The gain is one source of truth per thing, not length.
- **2.2 (protocol and request helper)** waits until after 5.1, as planned: 5.1 removes most of the storage relay it would formalize.

### 2.1 One settings definition
The defaults are copied in **five** files ([shared/state.js](src/shared/state.js), [ui/state.js](src/ui/state.js), [bridge.js](src/bridge.js), [background.js](src/background.js), [popup.js](popup/popup.js)). A unit test only exists to check that the copies agree. Add `src/common/settings.js` with `DEFAULTS` and `ALLOWED_SETTINGS` (the allowlist is in bridge.js now), import it everywhere, and delete the "defaults agree" test.

### 2.2 One message protocol
Four channels, all keyed by raw strings spread over 9+ files:
- BroadcastChannel `'vod-unmuter'` (hook ↔ ui ↔ page-bridge): `hello`, `settings`, `deleteSaved`, `pinState`, results/state…
- `window.postMessage` with `source: 'vod-unmuter-bridge' | 'vod-unmuter-page'`: `getSettings`, `storageReply`, `addAutoChannel`, `applyBackupSettings`, `refreshSavedCache`
- page-bridge storage `action`s: `list`, `delete`, `deleteBatch`, `deleteAll`, `deleteChannel`, `pin`, `compress`, `autosave`, `diag`
- `runtime.sendMessage` `vu:` kinds: `storage`, `autoPing`, `autosave`, `autosaveDone`, `autosaveFinished`, `autoCheckNow`

Add `src/common/protocol.js` with the names as constants plus JSDoc `@typedef`s for each payload. Also add one `request(channel, msg, timeoutMs)` helper to replace the separate id/timeout/listener code in `askPage` (bridge.js), `collectReplies` (ui/diagnostics.js) and `ask` (popup.js).

### 2.3 Small shared helpers
`mb()`, `el()`/`h()`, the `ago` formatters and the logger prefix styling are duplicated between popup, ui and background. Move them to `src/common/format.js` and `src/common/dom.js`.

---

## Phase 3 — Break up the hotspots

One module per commit, tests after each. These are candidates from a structural read. Confirm each split when you open the file.

**Status (branch `v2-esbuild`): done except the last row.**
- `popup.js` (494 lines) → `shared.js`, `tabs.js`, `settings.js`, `saved-list.js`, `channels.js`, `status.js`, and an 11-line `popup.js` entry.
- `save-compress-jobs.js` (381) → `packing.js` (57), `save-jobs.js` (174), `compress-jobs.js` (180). The AAC re-encode step was copied in `runCompress` and `compressSaved`; it's now `aacInput()` + `reencodeSaved()` in `packing.js`.
- `background.js` (376) → `extension/state.js` (logging, saved state), `twitch-vods.js` (findWork), `tabs.js`, `results.js` (results, badge, notifications), and `background.js` (144: schedule, check, and every event listener, so the service worker registers them at start).
- `seekbar.js` → `ui/skip-muted.js` (findMutedRangeToSkip, maybeSkipMuted, toast). `findPlayer()` moved to `ui/dom.js`.
- `recovery-state.js` (233) → `recovery-state.js` (117: jobs, current job, eviction) + `ui-report.js` (128: describe, reasonOf, buildRanges, sendResult…).
- **Not done:** grouping `shared/state.js`'s caches. `evictVodState` already clears each map, so this would be a behaviour-sensitive change for little gain. Revisit with 5.1.

| File | Lines | Split idea |
|---|---|---|
| [popup/popup.js](popup/popup.js) | 503 | It already has section banners: `tabs`, `settings`, `saved audio`, `auto-save`, `troubleshooting`. One module each under `popup/` plus a small entry. |
| [save-compress-jobs.js](src/recovery/save-compress-jobs.js) | 380 | Imports from 12 modules. Split into `save-jobs.js` (saveFromBytes, maybeSaveAll, dropBehind, noteSaved), `compress-jobs.js` (scheduleCompress, runCompress, compressSaved, leadInFrames) and `packing.js` (packLossless, packAdts, mp4Frames). |
| [background.js](src/background.js) | 379 | `twitch-api.js` (gql, findWork), `auto-save-scheduler.js` (schedule, check, pickTab, tab handling), `notifications.js` (notify, badge). |
| [seekbar.js](src/ui/seekbar.js) | 326 | Pull the skip-muted logic (`findMutedRangeToSkip`, `maybeSkipMuted`, toast) into `ui/skip-muted.js`. It's already the most tested piece. |
| [recovery-state.js](src/recovery/recovery-state.js) | 233 | Job registry (jobs, jobOf, switchVod, evict) vs. reporting to the UI (sendResult, sendState, throttledProgress, scheduleResult). |
| [shared/state.js](src/shared/state.js) | — | Nine module-level `Map` caches. Group them into one `caches` object with a `clearVod(vodBase)` method, so eviction (`evictVodState`) can't miss one. |

---

## Code length: where the lines actually are

Baseline: about 5,000 lines of JS code plus 643 comment lines in `src/` + `popup/`, and 631 lines in `build.mjs`. Comments are 13% of the JS and mostly record measured Twitch behaviour. **Keep them.** Squeezing code onto fewer lines doesn't count as a saving.

| Change | Where | Est. saving |
|---|---|---|
| esbuild replaces the tokenizer and assembler (phase 1) | build.mjs | **~380** |
| One request/reply helper | `askPage` (bridge.js), `collectReplies` (ui/diagnostics.js), `ask` (popup.js), reply side of page-bridge.js | ~40 |
| One `twitchGql(query, { auth })` helper; Client-ID declared once (now in 3 files) | background.js, popup.js `checkDeletedVods`, channel-form.js, page/auto-save.js | ~30 |
| Shared `h()`/`el()`, `mb()`, day/ago formatters, logger badge CSS | popup.js, ui/dom.js, ui/backup-page.js, bridge.js, background.js | ~30 |
| One AAC-support check (popup's `checkAacSupport` vs `aacSupported` in media/aac-compression.js; confirm they match) | popup/channel-form.js, media | ~15 |
| Settings defaults in one place, plus delete the test that compares the copies (phase 2.1) | 5 files + modules.test.mjs | ~25 |
| page-bridge `answerStorage` if-chain → `{ action: handler }` table | page/page-bridge.js | ~10 |
| Saved-VOD list rendered twice (popup `render`/`vodLines` vs backup page export list). Share the row builder once both are bundled. **Read both first** | popup.js, ui/backup-page.js | 50–100? |
| **Realistic total** | | **~550–650 (~10%)** |

Moving the inline CSS strings (`UI_CSS` in ui/dom.js, about 100 lines, and the backup page's `<style>`) into `.css` files imported with esbuild's `text` loader makes the JS shorter, but the total stays the same. Do it for readability, not length.

Beyond about 10%, length comes off only by **removing features**. That's a product decision, not a refactor. Candidates to decide on:
- TwitchNoSub integration in auto-save (~70 lines in auto-save.js)
- the in-page diagnostic report (ui/diagnostics.js) vs. the popup's self-check: two troubleshooting paths
- compatibility shims: `'watched'` → `'unplayed'` save mode, clearing `deletedVodCache` (v1). Small, but they can go once nobody is on those versions.

Saved-audio/backup format readers are **not** candidates (see non-negotiables).

---

## Phase 4 — Type checking without TypeScript files

- Add `typescript` as a devDependency and a `jsconfig.json` with `checkJs`, `noEmit`, `strict: false`, `noUnusedLocals: true`, and `npm run typecheck` in CI.
- Turn on `// @ts-check` file by file, starting with `common/protocol.js`, then `media/*` (pure byte code, where types catch the most), then `storage/*`.
- Add typedefs for the main shapes: `Job`, `Segment`, `SavedRecord`, `Settings`.
- This also brings back the dead-code check that phase 1 drops.

---

## Phase 5 — Backend changes

**Status (branch `v2-esbuild`):**
- **5.1 implemented.** What was built:
  - `src/store/` (the host, in `host.html`, a hidden web-accessible frame that `bridge.js` puts under `<html>` on www.twitch.tv): `db.js`, `saved-db.js`, `gone-db.js`, `backup-db.js`, `api.js` (the function table), `serve.js` (answers `{ id, fn, args }` on a MessagePort), `host-entry.js`.
  - `src/storage/client.js` (the hook's side). The page uses the port it gets from `bridge.js` (`getStorePort` / `storePort`). Player workers go through the page on a per-tab `BroadcastChannel("vod-unmuter-store:<tab>")`, answered by `page/store-relay.js`. Requests answer `undefined` when unavailable (no host after 6 s, or no answer in 20 s, except backup import/export).
  - `storage/saved-audio.js` and `storage/gone-cache.js` keep their names and signatures for the rest of the hook; the database calls became host requests. `storage/idb.js` is gone (`records.js` keeps `recBytes`/`vodInfo`).
  - `page/migrate.js`: top frame of www.twitch.tv, 3 s after load, one tab at a time (Web Locks). Copies 1.x's `vod-unmuter` (vods via `mergeVods`, audio in batches of 40 via `addRecords`, which skips keys already there) and `vod-unmuter-gone`, then deletes both. Safe to interrupt.
  - Popup: reads and changes saved audio directly (`storeApi`), then tells open tabs (`savedChanged` → `bridge.js` → `page-bridge.js` → `deleteSaved` / `pinState` on the channel). Compression and the diagnostic report still go through a tab. `savedCache`, `cacheList` and `refreshSavedCache` are gone.
  - The build fails if the page or worker bundle imports `src/store/`.
  - Found in testing and fixed: the backup page replaced all of `<html>`, removing the storage frame. It now keeps it.
  - Added after: migration on update (background tab) and conversion of 1.x's record formats; see "2.0.0 → 2.1.0" below.
  - Not done: Firefox Android not tested; the backup page still lives on `twitch.tv/robots.txt` (it could move to an extension page now); if the frame is removed by something else, the page doesn't reconnect (requests time out as "unavailable").
- **5.4 done.** `makeLimiter` has `slowDown()` / `calm()`. Probes and saves halve their concurrency on 429/503 and honour `Retry-After` (max 30 s), with one "Twitch answered 429" info line per 10 s. Unit-tested.
- **5.3 blocked:** `test/` is gitignored, so GitHub Actions has no `test/twitch-check.cjs` to run. The existing CI also fails on every push since 1.6: the old build's dead-code check read `test/unit`, which isn't on GitHub. The new build drops that check, but CI's `npm run test:unit` step still needs `test/unit` tracked. Needs a decision: track `test/unit`, `test/lib/twitch.cjs` and `test/twitch-check.cjs` (no live VOD fixtures), or drop those CI steps.
- **5.2 not started** (needs a stutter measurement on real hardware, not headless Chrome).

### 5.1 Saved audio moves to the extension's own storage (headline of 2.0)

**Problem.** All saved audio lives in **twitch.tv's** IndexedDB ([src/storage/idb.js](src/storage/idb.js): databases `vod-unmuter` and `vod-unmuter-gone`). That has three consequences:
- "Clear cookies and site data" for twitch.tv (a common fix for Twitch login problems) deletes every save. The browser can also evict it: nothing calls `navigator.storage.persist()`, and in Firefox that call would prompt the user on twitch.tv's behalf.
- The quota is shared with Twitch's own data, hence `maxStorageMB` and the evict-oldest logic in `makeRoom()` ([saved-audio.js](src/storage/saved-audio.js)).
- The popup can't read its own data. It needs an open Twitch tab, relayed through `bridge.js` → `page-bridge.js` `answerStorage`, plus the `savedCache` copy in `storage.local` and the "Open www.twitch.tv to manage saved audio" fallback.

**Change.**
- Add `unlimitedStorage` to the manifest permissions. Saved audio goes in the **extension origin's** IndexedDB.
- Add `storage/host.html` (listed in `web_accessible_resources`, matching twitch.tv only). It's a hidden iframe that `bridge.js` puts into the top Twitch frame. The page and player worker send it records with `postMessage` (ArrayBuffers as transferables), through a `MessageChannel` port that the bridge hands to the page, so no other page script can talk to it.
- The iframe owns the database and runs the current `storage/*` code unchanged (`idb.js`, `saved-audio.js`, `gone-cache.js`). Only where it runs changes.
- The popup and backup page open the same database directly. Delete `answerStorage`'s storage actions, `savedCache` / `cacheList`, and the popup's "no Twitch tab" path. That's code removed, which offsets the new host page.
- `makeRoom()` keeps the user's storage limit, now as a preference rather than a quota workaround.

**What doesn't move.** Downloading originals still happens in the Twitch page or player worker. Twitch's CDN only serves originals to `Origin: https://www.twitch.tv` (see `RESTRICTED` in [shared/state.js](src/shared/state.js)), so auto-save still needs a Twitch tab.

**Migration from 1.x.** On the first 2.0 load of a twitch.tv page, the page reads the old `vod-unmuter` and `vod-unmuter-gone` databases and streams the records to the host in batches. It marks each VOD as migrated and deletes the old database only after every record is confirmed written. If the migration is interrupted, it picks up where it stopped. Keep the 1.x record-format readers (`fmt: adts | deflate | aac` and the old `packets`), and keep `.vodunmuter` import working.

**Prototype results (Dec 2026, Chrome for Testing + Firefox 140+, headless).** A throwaway extension with a hidden `host.html` iframe, a MessageChannel port handed by the isolated content script, 150 records of 200 KB, on `twitch.tv/robots.txt` and `twitch.tv/directory`:
1. **Unpartitioned: yes.** The background script counts all 150 records the iframe wrote, in both browsers, on both pages.
2. **Quota:** Chrome extension origin about 560 GB (vs about 10.7 GB for twitch.tv). Firefox: 10 GB either way (`unlimitedStorage` doesn't change `estimate()` there; `persisted()` is false in both).
3. **CSP: no problem.** The iframe loads on both pages in both browsers.
4. **Throughput: same.** 150 × 200 KB took 34–113 ms through the iframe vs 18–507 ms straight into twitch.tv's IndexedDB.
5. **Survives clearing twitch.tv site data (Chrome, CDP `Storage.clearDataForOrigin`):** twitch.tv's own copy went 150 → 0, the extension's stayed at 150.

Still to design: saves happen in the **player worker** (`saveFromBytes`), which can't reach the iframe. Records go worker → page (BroadcastChannel or `postMessage` with transfer) → port → iframe.

**Prototype first (go/no-go).** In Chrome, Firefox desktop and Firefox Android, check:
1. the iframe's storage is the unpartitioned extension origin, the same database the popup sees;
2. `unlimitedStorage` lifts the quota;
3. there's no CSP problem embedding the iframe on twitch.tv;
4. throughput for a 1,000-segment save is no worse than now.

If any of these fails, the fallback is to keep twitch.tv storage and call `navigator.storage.persist()` (Chrome only).

**Ordering.** Do this **before** phase 2.2 (message protocol), since it removes most of the storage relay that 2.2 would otherwise formalize.

### 5.2 Compression out of the player worker (measure first)

`scanSegments` → `scheduleCompress(job)` ([scan-scheduler.js:172](src/recovery/scan-scheduler.js:172)) runs the AAC decode and re-encode ([aac-compression.js](src/media/aac-compression.js)) about 15 s after saving, in **Twitch's player worker**, on the VOD being watched.
- **Measure:** dropped frames or stalls on a mid-range laptop while a long VOD compresses (`video.getVideoPlaybackQuality()`, or player buffering events).
- **If it's visible:** run compression in a dedicated worker started by the page, or by the 5.1 host iframe so it sits next to the database. Alternatively, defer it until the player is paused or the tab is hidden.

### 5.3 Daily Twitch check in CI

[.github/workflows/build.yml](.github/workflows/build.yml) only runs on push or PR, and `npm run check-twitch` is manual. Add `.github/workflows/twitch-check.yml` with `schedule: cron` daily plus `workflow_dispatch`. It runs `npm --prefix test ci && npm run check-twitch`, and on failure opens or updates an issue (`permissions: issues: write`). This warns you when Twitch changes its playlist, file names or GQL before users do.

### 5.4 Back off when Twitch pushes back

Probes run `MAX_PARALLEL = 48` at a time ([constants.js:66](src/shared/constants.js:66)) with a fixed 3 tries (`probeOnce`, [probe-resolver.js](src/recovery/probe-resolver.js)). If Twitch starts limiting request rates, those failures read as "unknown/deleted".
- On 429/503: halve the limiter's concurrency (`makeLimiter` gets an adjustable `max`) and honour `Retry-After`. Climb back up after a run of successes.
- Log it, so the diagnostic report shows "Twitch slowed us down" instead of missing audio.

### 5.5 Less BroadcastChannel traffic

Every Twitch tab gets every message on the `vod-unmuter` channel and filters by `tab`. After 5.1, storage events (`deleteSaved`, `pinState`) come from one place. Consider per-tab channel names (`vod-unmuter:<tab>`) for hook ↔ UI traffic. Low priority.

---

## Phase 6 — Storage v2 (still 2.0.0: no released version uses the extension's storage yet)

Owning the storage (5.1), and converting 1.x's data on the way in, means its layout can be redesigned now without any compatibility cost.

**6.4 (decided after 6.3): storage moves back to twitch.tv's origin.** Testing a dev build showed the cost of extension storage: removing the extension (or a temporary add-on) deletes it, with no way to keep it (Firefox's `keepStorageOnUninstall` is a developer pref; Chrome has nothing). 1.x's twitch.tv storage survives that, and only loses data when twitch.tv's site data is cleared, which backups cover. The storage code (6.1, 6.2) didn't change, only where it runs:
- `src/store/` runs in a **storage worker** the page starts from a Blob (`store/worker-entry.js`, bundled as `__VU_STORE_WORKER__`; marked `__vodUnmuterHooked` so the player hook isn't added to it). Twitch's origin, so twitch.tv's IndexedDB; a worker, so compression never slows the page or the player.
- 1.x's database is upgraded **in place** (version 3). The 5.1 migration (`page/migrate.js`, `extension/migration.js`), the hidden extension frame, `unlimitedStorage` and `web_accessible_resources` are gone.
- The popup asks through the background (`extension/menu-relay.js`): an open Twitch tab, or, for the Saved tab only, a `twitch.tv/robots.txt` background tab it opens and closes a minute after the last request. Suggestions and the status check only use an already-open tab.
- The backup page is back on `twitch.tv/robots.txt#vod-unmuter-backup` (a backup file is too big for extension messaging); popup/backup.html is gone.
- New browser suite `upgrade-1x` (in-place upgrade: parts, pin, position, deleted files merged). `network-errors` now checks the result comes back soon after an outage (8 s) instead of expecting "not checked yet": the 5.4 back-off sends far fewer requests during an outage (249 vs 1,233), and `makeLimiter` now returns to full speed once Twitch has been calm for 5 s.

**Status (branch `v2-esbuild`): 6.1–6.3 done.**
- 6.1: `store/db.js` version 2 (`audio`, `parts`, `vods`, `gone`), with an upgrade from version 1 (checked once in Chrome: parts filled, counters dropped, pin kept). `saved-db.js` adds totals up in `listSaved` and `putRecord`; no write keeps counters any more.
- 6.2: `media/aac-encode.js` (WebCodecs, no hook state) is used by `store/compress-db.js` (`compressVod`, `compressVods`, with progress through the port and the worker relay). `recovery/compress-jobs.js` is now about 80 lines of queueing, progress and logging. `recovery/save-jobs.js` `fetchLead()` stores `lead` (last 8 ADTS frames of the part before) with the first part of each stretch. `media/aac-support.js` keeps the hook's "AAC available?" flag; `KBPS` lives in `aac-config.js`. New browser suite `compress`: all parts AAC 96 kbps, stretch starts carry `lead`, totals follow.
- 6.3: `popup/backup.html` + `backup.js` (applies backup settings itself; compresses in the page). The panel's "Export to a file" asks the background to open it (`openBackup`). Removed: `ui/backup-page.js`, the page's export/import API, bridge.js `applyBackupSettings`. The UI bundle went from 68 to 57 KB.

### 6.1 One database, computed totals
- One IndexedDB `vod-unmuter` (version 2) on the extension's origin:
  - `audio`: `"<vod>|<num>"` → record (`adts` / `aac`)
  - `parts`: `"<vod>|<num>"` → `{ bytes }`
  - `vods`: VOD metadata only (channel, title, vodId, streamedAt, savedAt, pinned, behind, muted, restorable)
  - `gone`: the deleted-files cache, which was a separate database
- `segments` and `bytes` are no longer counters updated by every write, delete and import (`putRecord`, `deleteSavedSegments`, `addRecords` all did read-modify-write on them). `listSaved` adds them up from `parts`, which is small and read in one `getAll`.
- Upgrade from version 1 (2.0 development builds only): fill `parts` from `audio`, strip the counters from `vods`, delete the separate `vod-unmuter-gone` database.

### 6.2 Compression in the storage page
- Re-encoding to AAC moves from the player worker (where it competed with Twitch's player; see 5.2) to the storage page. It's an extension page and has WebCodecs (Chrome; Firefox has no AAC encoder either way).
- A seamless join needs the end of the part before each muted stretch. That part isn't muted, so it isn't saved, and the 1.x code downloaded it at compression time. Now it's downloaded once when saving (`lead`: the last 8 ADTS frames, a few KB, stored in the record), so compression needs no network and can run anywhere the storage is.
- The hook asks `compressVod(vodKey, kbps)` with progress; the popup and backup page ask `compressVods(vodKeys, kbps)`.

### 6.3 Backup page as an extension page
- `popup/backup.html` replaces `twitch.tv/robots.txt#vod-unmuter-backup`. It reads and writes the storage directly, compresses there, applies backup settings straight to `storage.sync`, and needs no Twitch tab.
- Removes `ui/backup-page.js` from the in-player UI bundle, the page's export/import API, and bridge.js's `applyBackupSettings`.

---

## Phase 7 — 2.0 features (after the refactor)

Candidates from the review, in suggested order:
1. ~~Auto-save followed channels (read follows via GQL with the user's own Twitch login).~~ Done: setting `autoFollowed`, `extension/followed.js` (list in storage.local `followedChannels`, read every 6 h in the auto-save tab), `page/auto-save.js readFollows()`: Twitch's persisted `ChannelFollows` query (hand-written follows queries all answer "service error", 2026-12). Page 1 (100) needs only the login; later pages need Twitch's integrity headers, taken from Twitch's own requests in a tab, so our robots.txt tab reads the 100 most recent and asks another open Twitch tab for the rest. The query id is updated from Twitch's own requests (twitch.tv localStorage `vod-unmuter-follows-hash`).
2. Badges on channel video pages: saved / "~N h left to save" / gone.
3. Recover from clips that overlap muted parts. First measure whether clips of muted moments keep their sound.
4. Export restored audio as a standard audio file.
5. Scheduled backups, or a "no backup in 30 days" reminder (easier once 5.1 is done).

---

## 2.0.0 → 2.1.0: what 2.0 guarantees, and what 2.1 removes

**2.0.0 upgrades 1.x's storage in place** (no copy, no move): the storage worker opens twitch.tv's `vod-unmuter` at version 3, and `store/maintenance.js` then merges 1.x's `vod-unmuter-gone` and converts 1.x's older record formats to `adts` (`storage/records.js currentRecord()`, applied to backup imports too). Both steps are recorded in `meta` and resume if interrupted.

**2.1.0 can remove:**
- `recordToAudio`'s branches for `!rec.fmt` and `fmt: 'deflate'` (saved-audio.js).
- The `'watched'` → `'unplayed'` save-mode alias (popup/settings.js, shared/state.js comment) and the `deletedVodCache: null` cleanup (popup/saved-list.js).

**2.1.0 should keep** the version 1 → 3 upgrade and `maintenance.js`: a user who doesn't open Twitch while 2.0 is installed goes straight from 1.x to 2.1. They are small, and do nothing once done. `currentRecord()` also keeps 1.x backup files importable.

---

## Release checklist for 2.0.0

- [ ] Bump `manifest.json` / `package.json` / README zip names to `2.0.0` and add `## 2.0.0` to CHANGELOG (`npm run check-version`).
- [ ] Load a 1.7 profile with saved audio and backups, update to 2.0, and check that everything still plays and restores.
- [ ] Migration (5.1): interrupt it halfway (close the tab), reopen, and confirm it resumes with nothing lost or duplicated. Then clear twitch.tv site data and confirm the saves survive.
- [ ] PRIVACY.md / STORE_LISTING.md: explain the new `unlimitedStorage` permission and that saved audio now lives in the extension's own storage.
- [ ] Note the bundle sizes and the AMO source zip in CHANGELOG / RELEASE.md.
