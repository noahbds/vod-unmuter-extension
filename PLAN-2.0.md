# Twitch VOD Unmuter — v2.0 Refactor Plan

**Target release:** `2.0.0`
**Baseline:** `main` (`1537611`, [manifest.json](manifest.json) `1.7.0`)
**Goal:** same behaviour, cleaner structure. No new features until phases 1–3 land.
Every phase ends with `npm run test:unit`, `npm run build`, and the browser suites (`npm test`) green, and can ship on its own.

**Non-negotiables (kept from 1.x):**
- 100% local, no servers, no telemetry ([PRIVACY.md](PRIVACY.md)).
- Saved audio written by 1.x (IndexedDB records, backup files) stays readable. (Phase 6 changed the layout, upgrading 1.x's database in place.)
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
- **5.1 tried, then reversed by 6.4.** Saved audio moved to the extension's own storage for a while (a hidden extension frame, `unlimitedStorage`, a migration from 1.x). Removing the extension then deleted everything, so it moved back to twitch.tv's storage (6.4). What stayed from 5.1: the storage code in `src/store/` and the client/host split (`storage/client.js`).
- **5.2 done by 6.2**: compression runs in the storage worker, not Twitch's player worker.
- **5.3 blocked:** `test/` is gitignored, so GitHub Actions has no `test/twitch-check.cjs` to run, and CI's `npm run test:unit` step fails for the same reason. Needs a decision: track `test/unit`, `test/lib/twitch.cjs` and `test/twitch-check.cjs` (no live VOD fixtures), or drop those CI steps.
- **5.4 done.** `makeLimiter` has `slowDown()` / `calm()`: probes and saves halve their concurrency on 429/503, honour `Retry-After` (max 30 s), and go back to full speed once Twitch has been calm for 5 s.
- **5.5 not started** (low priority).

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

## Phase 6 — Storage v2

**Status (branch `v2-esbuild`): done.** Where it ended up:

### 6.1 One database, computed totals
- twitch.tv's IndexedDB `vod-unmuter`, version 3: `audio` (`"<vod>|<num>"` → record, `adts` / `aac`), `parts` (`"<vod>|<num>"` → `{ bytes }`), `vods` (metadata only), `gone` (the deleted-files cache, formerly its own database), `meta`.
- A VOD's `segments` and `bytes` are added up from `parts` when read (`listSaved`, `putRecord`), never stored, so no write has to keep counters right.
- 1.x's database is upgraded **in place** (`store/db.js`), then `store/maintenance.js` merges 1.x's `vod-unmuter-gone` and converts 1.x's older record formats (`storage/records.js currentRecord()`). Both steps are recorded in `meta` and resume if interrupted.

### 6.2 Compression next to the database
- `src/store/` runs in a **storage worker** the page starts from a Blob (`store/worker-entry.js`, bundled as `__VU_STORE_WORKER__`, marked `__vodUnmuterHooked` so the player hook isn't added to it). Same origin as the page, so twitch.tv's storage; its own thread, so compression never slows the page or the player.
- A seamless AAC join needs the end of the part before each muted stretch. It's downloaded once when saving (`lead`: the last 8 ADTS frames, stored in the record), so compression needs no network.
- `store/compress-db.js` (`compressVod`, `compressVods`, with progress); `recovery/compress-jobs.js` is the hook's queueing and logging.

### 6.3 Backup page
- Tried as an extension page; back on `twitch.tv/robots.txt#vod-unmuter-backup` with 6.4 (a backup file is too big for extension messaging, and the page reaches the storage directly).

### 6.4 Storage on twitch.tv's origin (decision)
- Removing the extension (or a temporary add-on) deletes the extension's own storage, with no way to keep it. twitch.tv's storage survives that and only goes when twitch.tv's site data is cleared, which manual backups cover. Saves stay there; backups stay manual.
- Consequences, and how they're handled:
  - Only a twitch.tv page can read saved audio. The menu shows the extension's copy of the saved list (`savedCache` in storage.local, details only), which every www.twitch.tv page refreshes when saved audio changes (`page/store-relay.js` → `bridge.js`).
  - Deleting, pinning, compressing and auto-save need a Twitch tab (`extension/tabs.js`): an open one, or the extension's own `twitch.tv/robots.txt#vod-unmuter-work` tab, opened in the background and shown as a VOD Unmuter page (`ui/work-page.js`: what it's saving, progress, why the tab is open). It closes once nothing needs it.
  - A hidden twitch.tv frame (offscreen document / background page) was tried instead of that tab, and dropped: some Firefox setups give it no origin (`Origin: null`), and Twitch's video playlists (`usher.ttvnw.net`) then refuse it.
- Firefox can leave a Manifest V3 extension without its host permissions: the menu and welcome page show an **Allow** button (`common/access.js`), and nothing is opened without access.

---

## Phase 7 — 2.0 features (after the refactor)

Candidates from the review, in suggested order:
1. ~~Auto-save followed channels (read follows via GQL with the user's own Twitch login).~~ Done: setting `autoFollowed`, `extension/followed.js` (list in storage.local `followedChannels`, read every 6 h in the auto-save tab), `page/follows.js readFollows()`: Twitch's persisted `ChannelFollows` query (hand-written follows queries all answer "service error", 2026-12). Page 1 (100) needs only the login; later pages need Twitch's integrity headers, taken from Twitch's own requests in a tab, so the extension's own tab reads the 100 most recent and asks another open Twitch tab for the rest. The query id is updated from Twitch's own requests (twitch.tv localStorage `vod-unmuter-follows-hash`).
2. Badges on channel video pages: saved / "~N h left to save" / gone.
3. Recover from clips that overlap muted parts. First measure whether clips of muted moments keep their sound.
4. Export restored audio as a standard audio file.
5. A "no backup in 30 days" reminder (backups stay manual: see 6.4).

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
- [ ] Load a 1.7 profile with saved audio and backups, update to 2.0, and check that everything still plays and restores (in-place upgrade, `maintenance.js`).
- [ ] Remove and reinstall the extension: saved audio is still there.
- [ ] Firefox: install with twitch.tv access refused, check the Allow button; then the whole menu (Saved, Auto-save, Help) and the work tab, which the automated Firefox run doesn't cover. Firefox Android.
- [ ] Note the bundle sizes and the AMO source zip in CHANGELOG / RELEASE.md.
