# Reorganisation plan: `main` and `dev-debugging`

Status: **proposal, nothing done yet.** Written 2026-12-18, from `main` at
`18b12ac` (3.0.3) and `dev-debugging` at `1cb8c87`.

The goal: a project where the folder a file sits in says **where its code
runs**, every file name says **what it does** and is used only once, and every
function is explained **above** it, never inside.

What does **not** change:
- what the extension does;
- the saved data and how it is stored;
- the version number. 3.1.0 comes after this, as its own release.

---

## 1. What is wrong today

Measured on both branches: 177 code files, 21,000 lines.

### 1.1 Folders don't say where code runs

The extension is 8 separate programs ("bundles"), each running in a different
place:

| Bundle (built file) | Runs in | Source today |
|---|---|---|
| `src/background.js` | extension background (service worker / event page) | `src/extension/` (all but `bridge.js`) |
| `src/bridge.js` | content script, isolated world | `src/extension/bridge.js` |
| `src/hook.js` | Twitch's page, MAIN world | `src/hook/page-entry.js` + `src/page/` + the hook folders below |
| (inside `hook.js`) | Twitch's player worker | `src/hook/worker-entry.js` + `shared/ media/ storage/ recovery/ player/` |
| (inside `hook.js`) | storage worker (twitch.tv origin) | `src/store/` |
| `src/ui.js` | Twitch's page, MAIN world | `src/ui/` |
| `popup/*.html` | extension pages | `popup/` (outside `src/`) |
| `src/aac-encoder.js` | storage worker | copied from `node_modules` |

- The hook's code is spread over **six** top-level folders: `hook/`, `shared/`,
  `media/`, `storage/`, `recovery/`, `player/`. Nothing groups them.
- About 40 files carry the same line, "Hook module (page and player worker):
  see src/hook/core.js", because their folder can't say it.
- The README's file map is wrong: it shows `shared/`, `media/`, `storage/`,
  `recovery/`, `player/` and `page/` *inside* `src/hook/` and `src/store/`,
  which they are not.
- The extension pages (`popup/`) sit outside `src/`, while the build bundles
  them like any other code.

### 1.2 Names

**Confusing pairs:**
- `src/storage/` (the hook's side: asks for saved audio) vs `src/store/` (the
  storage worker that owns the database).
- `src/common/` (used everywhere) vs `src/shared/` (used only by the hook).

**The same file name in several places:**
- `state.js` ×3: background, hook, ui;
- `dom.js` ×2: `ui/dom.js` mostly re-exports `common/dom.js`;
- `tabs.js` ×2: the popup's tab bar vs the background's Twitch-tab picker;
- `settings.js` ×2: the popup's Settings tab vs the defaults;
- `worker-entry.js` ×2: player worker vs storage worker.

**Vague names:**
- `*-handler.js`, `api.js`, `serve.js`, `log.js`, `results.js`, `shared.js`;
- `stuck.js` (a watchdog for codecs);
- `probe-resolver.js` (request limits **and** where a part's sound comes from);
- `channel-handler.js` (messages between the page and the player worker, not
  Twitch channels).

**Prefixes repeated by hand:**
- 45 files named `popup/dev-*.js`;
- `src/dev/background-tools.js`, `hook-tools.js`, `page-tools.js`,
  `store-tools.js`.

### 1.3 Dependencies that go the wrong way

- The storage worker reads its record format from the hook's folder:
  `store/*-db.js` → `storage/records.js` (3 files).
- The media library imports the storage worker's logger:
  `media/aac-wasm.js` → `store/log.js`.
- `media/` mixes code for three bundles:
  - formats used by the hook;
  - AAC encoding used only by the storage worker;
  - `aac-config.js`, also used by the popup.

### 1.4 Files doing several jobs

Line counts as on `dev-debugging`; files over 300 lines, or with a
`// ---- section ----` banner inside, hold several topics:

| File | Lines (main / dev) | Topics inside |
|---|---|---|
| `recovery/probe-resolver.js` | 561 / 640 | request limiter and back-off, Twitch file URLs, other-quality order, refused kinds |
| `player/playlist-handler.js` | 367 / 579 | playlist rewrite, SSAI unwrap, token handling |
| `extension/background.js` | 309 / 381 | alarms and catch-up, the auto-save run, messages, install/update |
| `media/fragmented-mp4.js` | 346 | reading boxes, writing boxes, audio splice |
| `recovery/save-jobs.js` | 323 / 364 | saving parts, neighbour frames, storage room |
| `src/dev/findings.js` (dev) | 513 | every problem rule in one file |
| `src/dev/store-tools.js` (dev) | 416 | storage-worker dev tools |
| `popup/dev.js` (dev) | 400 | Dev page wiring and tab routing |
| `popup/dev-export.js` (dev) | 368 | export file layout |
| `popup/dev-tabs.js` (dev) | 237 | five tabs in one file (Overview, Channels, Storage, Tools, Compare) |

### 1.5 Dev code woven into `main`'s files

`dev-debugging` changes **44 of `main`'s files** (+1,380 / −213 lines). Most
of these changes are `trace(...)` calls added inside functions. As a result:
- every change on `main` to those files can conflict when merged into
  `dev-debugging`;
- moving or splitting a file (this plan) touches all of them.

### 1.6 Code in the wrong file, or written twice

Two automatic checks were run over both branches:
- functions with the same name defined in several files;
- exported items used by exactly one file, in another folder.

**Code written twice or more** (details in §3.4):
- **Formatting helpers:** about 30 small copies of the same helpers, mostly
  in the Dev page:
  - `plural` ×4;
  - sizes in MB / GB ×7;
  - durations ×5;
  - percentages ×3;
  - dates and times ×9;
  - `pad` / `clock` ×2.
- **The VOD playback token request:** written twice, in
  `page/auto-save.js` and in `player/playlist-handler.js`, with the usher
  playlist URL built by hand.
- **Small helpers:** `sleep` ×2, `median` ×2, version ordering ×2, `crc32` ×2
  (`build.mjs` and `popup/zip.js`), HTML `table` / `bars` / `esc` ×3.
- **Dev tools:** `note(error)` for crashes ×3, `faults` (fault injection) ×2.
- **Three loggers:** one each in the background, the hook and the storage
  worker, all built on `common/log-style.js`.

**A grab-bag file:** `src/shared/constants.js` holds 25 unrelated items:
- names for log lines;
- rules about the player's position;
- Twitch file names and quality folders;
- request limits;
- `sleep`, `stretches`, `capSize`.

Several of these are used by **one** file only (`MUTED_RE`, `FALLBACK_DIRS`,
`AHEAD_MIN_PLAY`, `POSITION_WAIT_MS`, `SAMPLE_SIZE`, `SKIP_REST_AFTER_H`,
`ALL_GONE_AFTER_H`, `requestFor`).

**Hand-written mirrors:** `storage/saved-audio.js` repeats about 15 of
`store/saved-db.js`'s functions (`loadRecord`, `putRecord`,
`deleteSavedSegments`, …), most of them one-line pass-throughs to the
storage worker.

**Same name, different job:**
- `folderOf` ×3;
- `bucketOf` ×2;
- `outcomeOf` ×2;
- `stretches` ×2;
- `ask` ×4;
- `describe`, `send`, `table`.

**Dev-only code inside `main`'s files** (on `dev-debugging`): exports that
only the dev tools use:
- `waitStateIdle` and `clearDevBuffer` (`extension/state.js`);
- `waitLeaveAloneIdle`;
- `waitMuteWatchIdle`;
- `dropGoneQueue`;
- `clearStorageFull`.

### 1.7 Comments

| | Count |
|---|---|
| Functions (top-level) | 1,210 |
| … with a comment right above | 548 (45%) |
| … with none | **662** |
| Comment lines inside function bodies | ~460 |
| Comments at the end of a code line | ~260 |
| Section banners (`// ---- x ----`) | in ~15 files |

The files with the most comments inside functions:
- `page/auto-save.js`;
- `extension/background.js`;
- `player/playlist-handler.js`;
- `recovery/save-jobs.js`;
- `extension/bridge.js`.

The comments themselves are valuable: measurements, Twitch's behaviour, the
reason for each limit. They must be **moved, not deleted**.

### 1.8 Code style

- No formatter and no linter for the code itself; `web-ext lint` only checks
  the built extension.
- Long lines: 2,422 lines over 120 characters, 860 over 200, 323 over 300.

### 1.9 Tests and tooling

- **The tests aren't in git.** `test/` is listed in `.git/info/exclude`: the 30
  test files exist only on this Mac. The GitHub checks never run them.
- One test helper (`test/unit/helpers/env.mjs`) imports a dev-only file, so on
  `main` some test files fail even when their tests pass.
- Four tests already fail on `dev-debugging`.
- `check-version` is a 400-character one-liner in `package.json`.
- Release steps are written twice: `RELEASE.md`, and the README's "Releasing"
  section added in 3.0.3. `RELEASE.md` is also out of date.
- On `dev-debugging`, three plan documents sit at the root (`PLAN.md`,
  `DEV-PAGE-PLAN.md`, `DEV-PAGE-IDEAS.md`).

---

## 2. Rules for the new layout

1. **One top-level folder per place the code runs.** Code used by several
   places goes in a library folder whose name says it's a library.
2. **Every file name is unique in the project.** An entry file is named after
   its bundle (`background.js`, `hook-page.js`, …), never `entry.js` or
   `main.js`.
3. **Names say the job:**
   - no `handler`, `utils`, `misc`, `api`, `shared`;
   - a prefix only when the folder doesn't already say it, so `dev-ssai.js`
     inside `pages/dev/tabs/` becomes `ssai-tab.js`.
4. **One topic per file**, about 300 lines at most. A `// ---- section ----`
   banner means the file should be split.
5. **Imports only go "down"**: an entry → its own folder → libraries
   (`common/`, `media/`). The rules are checked automatically (§6).
6. **Nothing that users' data depends on is renamed:**
   - `storage.local` keys (`autoState`, `devNotes`, …);
   - IndexedDB database and store names;
   - BroadcastChannel and message names;
   - the `#vod-unmuter-work` / `#vod-unmuter-backup` page addresses;
   - page globals (`__vodUnmuterTab`, …);
   - the `.vodunmuter` backup format;
   - the Firefox add-on id.
   
   Only code files and code names change.
7. **Files linked from outside stay where they are:**
   - `PRIVACY.md` (the store listings and the welcome page link to it);
   - `README.md` (the menu's "Full guide" links to it);
   - `LICENSE`, `CHANGELOG.md`.
8. **Code lives with its topic, not where it was first needed.** A function
   or constant moves to:
   - **the file of its topic**, so the playback token request goes with the
     other Twitch API code;
   - **next to its only user**, when one file alone uses it;
   - **a library** (`common/`, `media/`, `dev/analysis/`), when several
     bundles use it.
9. **Written once.** Two copies of the same code become one, in the place
   rule 8 gives. Two functions with the same name but different jobs get
   different names.
10. **No grab-bag files.** No `constants.js`, `utils.js`, `helpers.js` or
    `shared.js`: each item goes to its topic. A constant is defined in the
    file that uses it, or in a topic file (`request-limits.js`,
    `twitch-files.js`) when several do.
11. **New files are welcome**, when a topic has no file yet, or a file holds
    two topics. A new file follows rules 2–4.

---

## 3. The new layout

### 3.1 The repository

```
README.md  CHANGELOG.md  LICENSE  PRIVACY.md        stay (linked from outside)
manifest.json  package.json  package-lock.json
eslint.config.mjs  .prettierrc.json  .git-blame-ignore-revs   new (§6)
.editorconfig  .gitattributes  .gitignore  .nvmrc  web-ext-config.mjs
docs/
  ARCHITECTURE.md      new: the bundles, where each runs, how they talk
                       (the README's "Project files" and the technical part
                       of "How it works" move here; README links to it)
  RELEASE.md           was RELEASE.md + README "Releasing" (merged, updated)
  STORE_LISTING.md     was STORE_LISTING.md
  dev/                 dev-debugging only: PLAN.md, DEV-PAGE-PLAN.md, DEV-PAGE-IDEAS.md
assets/
  icons/               was icons/ (manifest paths updated)
  art/logo/            logo*.svg, original-logo*.svg, logo-512.png
  art/store/           store-*.png
  art/screenshots/     screenshot-*.png
tools/
  build.mjs            was build.mjs (npm scripts updated)
  bundles.mjs          new: the table of bundles (entry, output, where it runs,
                       dev-only or not), read by build.mjs and the checks
  verify-bundles.mjs   was scripts/verify-bundles.mjs
  check-version.mjs    was the one-liner in package.json
  check-comments.mjs   new (§5.4)
  check-layers.mjs     new: the import rules of §6, if ESLint can't say one
  read-export.mjs      dev-debugging only: was scripts/read-export.mjs
src/                   §3.2
test/                  §3.3
```

### 3.2 `src/`

```
src/
  background/            extension background
    background.js          entry (wiring only: listeners, messages, install)
    auto-save-schedule.js  alarms, catch-up after sleep       (from background.js)
    auto-save-run.js       one run: pick VODs, open the tab   (from background.js)
    background-state.js    log + autoState in storage.local   (was extension/state.js)
    stream-end-watch.js    saves right after a stream ends    (was end-watch.js)
    channel-vods.js        recent VODs of the channels (API)  (was twitch-vods.js)
    followed-channels.js   "Channels I follow"                (was followed.js)
    leave-alone.js
    menu-requests.js       the menu's saved-audio requests    (was menu-relay.js)
    run-results.js         badge, notifications               (was results.js)
    work-tab.js            the Twitch tab work runs in        (was extension/tabs.js)

  bridge/                content script, isolated world
    bridge.js              (was extension/bridge.js)

  hook/                  Twitch's page (MAIN world) and, copied, its player worker
    hook-page.js           entry: page                        (was hook/page-entry.js)
    hook-worker.js         entry: player worker               (was hook/worker-entry.js)
    hook-core.js           what both start                    (was hook/core.js)
    base/                  (was src/shared/; constants.js is dissolved, §3.4)
      log-names.js         names in log lines                 (from constants.js)
      hook-log.js          (was logger.js)
      hook-state.js        (was shared/state.js)
      global-scope.js      (was scope.js)
      timed-fetch.js
    player/                what the player asks for
      playlists.js         rewrite quality playlists          (from playlist-handler.js)
      ssai-unwrap.js       swap the SSAI playlist             (from playlist-handler.js)
      ssai-token.js
      segments.js          (was segment-handler.js)
      worker-messages.js   page <-> player worker             (was channel-handler.js)
    recovery/              finding and saving the sound
      request-limits.js    limiter, back-off, patient fetch   (from probe-resolver.js)
      sound-sources.js     which file, which quality          (from probe-resolver.js)
      refused-kinds.js     skip kinds Twitch keeps refusing   (from probe-resolver.js)
      check-order.js       (was scan-scheduler.js)
      save-parts.js        (was save-jobs.js, minus neighbours)
      neighbour-frames.js  AAC frames around a muted stretch  (from save-jobs.js)
      compress-requests.js (was compress-jobs.js)
      part-packing.js      (was packing.js)
      player-position.js   "ahead of / behind the player"     (from constants.js)
      recovery-state.js
      ui-updates.js        what the UI is told                (was ui-report.js)
    saved-audio/           the hook's side of the storage worker (was src/storage/)
      store-client.js      (was client.js)
      saved-parts.js       (was saved-audio.js)
      deleted-files.js     (was gone-cache.js)
    page-only/             never in the player worker          (was src/page/)
      tab-id.js            (was hook/tab.js)
      page-bridge.js
      store-relay.js
      worker-injection.js
      auto-save-runner.js  (was page/auto-save.js)
      follows-reader.js    (was follows.js)
      backup-relay.js      (was page/backup.js)
      twitch-login.js

  store-worker/          the storage worker (owns IndexedDB, twitch.tv origin)
    store-worker.js        entry                              (was store/worker-entry.js)
    store-requests.js      what the hook may ask              (was api.js)
    port-server.js         answers on a MessagePort           (was serve.js)
    store-log.js           (was log.js)
    database.js            open, upgrade, ranges              (was db.js)
    saved-db.js
    deleted-db.js          (was gone-db.js)
    backup-db.js
    compress-db.js
    aac/                   storage worker only                 (from src/media/)
      aac-encode.js
      aac-wasm.js          takes a logger instead of importing store-log
      codec-watchdog.js    (was stuck.js)

  ui/                    the player's UI on Twitch (MAIN world)
    ui.js                  entry                              (was entry.js)
    ui-state.js            (was ui/state.js)
    counter-panel.js       (was panel.js)
    seekbar.js
    explanations.js
    skip-muted.js
    watch-log.js
    diagnostics.js
    full-pages/            pages shown at twitch.tv/robots.txt#…
      backup-page.js
      work-page.js
      page-links.js        links to these pages               (from ui/dom.js)

  pages/                 the extension's own pages (was popup/)
    menu/                  (was popup.html, the toolbar menu)
      menu.html  menu.css  menu.js
      tab-bar.js           (was popup/tabs.js)
      auto-save-tab.js     (was channels.js)
      saved-audio-tab.js   (was saved-list.js)
      settings-tab.js      (was popup/settings.js)
      help-tab.js          (was status.js)
    welcome/
      welcome.html  welcome.css  welcome.js
    page-parts/            used by several pages
      channel-input.js     (was channel-form.js)
      confirm-box.js       (was confirm.js)
      background-request.js  the pages' request to the background (from popup/shared.js)

  common/                library: every bundle may use it
    settings-defaults.js   (was common/settings.js)
    messages.js            message types between bundles      (was protocol.js)
    twitch-names.js        (was twitch.js; the name follows what it holds)
    dom.js
    log-style.js
    build-id.js            (was build.js)
    host-access.js         (was access.js)
    watched-ranges.js      (was watched.js)
    saved-format.js        record format, hook + storage worker (was storage/records.js)
    aac-config.js          (was media/aac-config.js; hook + menu)
    format.js              numbers, sizes, durations, dates, plural (§3.4)
    timing.js              sleep
    ranges.js              stretches, capSize                 (from constants.js)
    twitch-files.js        Twitch file and folder rules       (from constants.js)
    twitch-vod-access.js   playback token + usher playlist URL (from auto-save + SSAI)
    zip-crc.js             crc32 (build + Dev page export)

  media/                 library: audio and video formats (hook, storage worker)
    transport-stream.js
    fragmented-mp4.js      split if it stays over ~300 lines: mp4-read.js, mp4-write.js
    adts-muxer.js
    deflate.js
    aac-support.js         (hook only: moves to hook/base/ if nothing else uses it)
```

#### `dev-debugging` only

```
src/
  dev/
    analysis/            pure: reads a log or an export (was src/dev/*.js, the pure ones)
      aggregate.js anonymize.js answers.js archive.js awake.js causes.js
      compare.js contexts.js coverage.js crash.js failures.js inspect.js
      lifespan.js never.js perf.js playback.js playlists.js race.js report.js
      rules.js signals.js sleep.js slice.js sound.js ssai.js stall.js
      story.js vod-test.js waste.js
      findings/          was findings.js (513 lines): one file per group of rules
    collect/             records what happens, per bundle (all dev-only code
                         that today sits in main's folders moves here)
      background/        background-tools.js, background-export.js,
                         background-watch.js, held.js, mute-watch.js
      hook/              hook-tools.js, hook-watch.js, ssai-info.js,
                         request-stats.js, trace-info.js, dev-log.js
      page/              page-tools.js
      store-worker/      store-tools.js (split), store-watch.js, dev-db.js
  pages/
    dev/                 the Dev page (was popup/dev*.js, dev.html, dev.css, zip.js)
      dev.html  dev.css  dev.js   (dev.js split: routing vs. page frame)
      kit/               dev-ui, charts, chart-tools, graphs, palette, zip
      data/              data, gather, parts, import, export, exportbox,
                         exports, library, notes, report-page
      tabs/              one file per tab, named *-tab.js:
                         overview, channels, storage, tools, compare (from dev-tabs.js),
                         ssai, runs, run, run-diff, vods, vod-more, inspect,
                         channel, compress, coverage, failures, log-and-trace
                         (was dev-lines), moment, problems, race, requests,
                         rules, sound, space, speed, state, story, timeline
```

The release build already leaves out the Dev page and empties the `*-tools.js`
files. With everything dev-only under `src/dev/` and `src/pages/dev/`, that
check becomes one rule: **nothing outside those two folders may import them**,
except through the stubs.

### 3.3 `test/` (committed to git)

```
test/
  helpers/          env.mjs (no dev import any more), fake-idb.mjs, mp4.mjs, ts.mjs
  background/  hook/  store-worker/  ui/  media/  common/   one folder per src/ folder
  simulation/       simulation, replay, worker-sandbox
  dev/              dev-debugging only (dev-*.test.mjs, answers, ssai-info)
```

A function's tests move with it.

### 3.4 Moving code between files

Splitting the big files (§1.4) is one part. This is the other: single
functions and constants that move to another file, to an existing file of
their topic, or to a new file. Found by the checks of §1.6. More will turn up
when the code is read closely in phase 4; each one follows rules 8–11.

#### New library files (one copy instead of many)

| New file | What moves into it | From |
|---|---|---|
| `common/format.js` | `plural`, sizes (`mb`, `size`, `num`), durations (`span`, `minutes`, `clock`, `pad`), percentages (`pct`), dates and times (`when`, `day`, `at`, `stamp`) | `common/dom.js` (`mb`), `ui/dom.js`, `popup/shared.js`, `popup/saved-list.js`, `extension/end-watch.js`; dev: `popup/dev-ui.js`, `dev-requests.js`, `dev-tabs.js`, `dev-ssai.js`, `dev-export.js`, `dev-run.js`, `dev-graphs.js`, `dev-report-page.js`, `src/dev/findings.js`, `story.js`, `store-watch.js`, `report.js`, `mute-watch.js`, `scripts/read-export.mjs` |
| `common/timing.js` | `sleep` | `shared/constants.js`, `extension/tabs.js` |
| `common/twitch-vod-access.js` | the VOD playback token query and the usher playlist URL. Its parameters stay as each caller has them today: auto-save asks with `platform: "web"`, the SSAI swap with `"_"`, so nothing changes | `page/auto-save.js`, `player/playlist-handler.js` |
| `common/twitch-files.js` | Twitch file and folder rules: `MUTED_RE`, `HAS_MUTED_RE`, `SUFFIXES`, `FALLBACK_DIRS`, `isMiss`, `prettyQuality`, `parseVodKey` | `shared/constants.js` |
| `common/log-style.js` (exists) | one `makeLog(where)`, used by the three loggers | `extension/state.js`, `shared/logger.js`, `store/log.js` |
| `common/zip-crc.js` | `crc32`; the build imports it too | `build.mjs`, `popup/zip.js` |
| `dev/analysis/stats.js` (dev) | `median`, `pctl`, `countBy`, version ordering | `src/dev/race.js`, `ssai.js`, `causes.js`, `perf.js` |
| `pages/dev/kit/html-report.js` (dev) | `table`, `bars`, `esc` for the static report and the command line | `popup/dev-report-page.js`, `scripts/read-export.mjs` |
| `dev/collect/crash-notes.js` (dev) | `note(error, ev)` and `faults()` | `src/dev/background-tools.js`, `hook-tools.js`, `store-tools.js` |
| `pages/dev/kit/time-axis.js` (dev) | `stepFor`, `waterfall` | `popup/dev-charts.js`, `dev-graphs.js`, `dev-run.js`, `dev-ssai.js` |

#### `shared/constants.js` is dissolved

| Item | Goes to |
|---|---|
| `jobName`, `partName`, `fileLabel`, `fmtTime` (names in log lines) | `hook/base/log-names.js` (new) |
| `isBehind`, `notAhead`, `AHEAD_MIN_PLAY`, `POSITION_WAIT_MS` (the player's position) | `hook/recovery/player-position.js` (new) |
| `MAX_PARALLEL`, `SAVE_PARALLEL` | `hook/recovery/request-limits.js` (with the limiter they size) |
| `SAMPLE_SIZE`, `SKIP_REST_AFTER_H` | `hook/recovery/check-order.js` (their only user) |
| `ALL_GONE_AFTER_H`, `PLAYING_MS` | `hook/recovery/ui-updates.js` / `recovery-state.js` (their users) |
| `requestFor` | `hook/player/segments.js` (its only user) |
| `MUTED_RE`, `SUFFIXES`, `FALLBACK_DIRS`, `isMiss`, `prettyQuality`, `parseVodKey` | `common/twitch-files.js` (above) |
| `stretches`, `capSize` | `common/ranges.js` (new), with `watched-ranges.js`'s range helpers if they match |
| `sleep` | `common/timing.js` (above) |
| `CHANNEL` (re-export) | removed: importers take it from `common/messages.js` |

#### Other moves

- **`storage/records.js` → `common/saved-format.js`:** the storage worker
  stops importing from the hook's folder.
- **`ui/dom.js`:** its formatting goes to `common/format.js`, its links to the
  full pages to `ui/full-pages/page-links.js`, and the file goes.
- **`popup/shared.js`:**
  - `timeAgo` goes to `common/format.js`;
  - `ask` (the menu's request to the background) goes to
    `pages/page-parts/background-request.js`;
  - the file goes.
- **The saved-audio client:** the pure pass-throughs in
  `storage/saved-audio.js` (`loadSavedNums`, `deleteSavedVods`,
  `expireSaved`, `listSaved`, `invalidateSavedTotal`, `noteVodCheck`,
  `updateVodInfo`, …) are replaced by one list of the storage worker's
  requests (`store-worker/store-requests.js`, shared through
  `common/saved-format.js`) and one generic caller. Only the wrappers that
  do something keep a function:
  - `loadSaved` converts the record to audio;
  - `saveRecord` handles a full storage;
  - `putRecord` reports quota errors.
- **Dev-only exports in `main`'s files** (on `dev-debugging`):
  - `waitStateIdle` and `clearDevBuffer` move to
    `dev/collect/background/`;
  - so do `waitLeaveAloneIdle` and `waitMuteWatchIdle`;
  - `dropGoneQueue` and `clearStorageFull` move to `dev/collect/hook/`.
  
  Where they need a module's private state, the module exposes one small
  hook point for them, the same way `trace` is handled (phase 3).
- **`extension/twitch-vods.js`:** its local `gql` wrapper (call, check the
  status, read JSON) becomes `gqlJson` in `common/twitch.js`.
  `popup/channel-form.js` and `popup/saved-list.js` use it too.
- **Same name, different job, renamed** (rule 9):
  - `folderOf`: `qualityFolderOf`, `vodFolderOf`, `answerFolderOf`;
  - `bucketOf`: `timeBucketOf` / `ssaiBucketOf`;
  - `outcomeOf`;
  - `stretches`: `mutedStretches` / `playedStretches`;
  - the four `ask` functions;
  - `describe`, `send`, `table`.

#### How each move is done

1. Move the code unchanged and update every import; the tests move with it.
2. Then, separately, merge copies that differ slightly. The surviving
   version must give the same results for every caller. Where two copies
   format differently (`plural` with and without thousands separators, sizes
   with 0 or 1 decimal), the shared function takes an option, so nothing on
   screen changes.
3. One commit per group in the tables above, so each is easy to review and
   to revert.

---

## 4. Built files (`dist/`)

Today the built files are `dist/<browser>/src/hook.js` and so on, plus
`dist/<browser>/popup/`. Proposed:

```
dist/<browser>/
  manifest.json
  background.js  bridge.js  hook.js  ui.js  aac-encoder.js
  pages/menu/…  pages/welcome/…  (pages/dev/… in dev builds)
  icons/
```

Users see no difference, since an update replaces every file. Nothing saved
depends on these paths.

---

## 5. Comments

### 5.1 The rules

1. **Each file starts with a short header**, at most 5 lines: what the file
   is for and anything every function in it shares. The folder already says
   where it runs, so the "Hook module … see core.js" lines go.
2. **Every function has a comment directly above it.** That includes
   internal and arrow functions assigned to a name; callbacks passed inline
   don't need one. It says:
   - what the function does or returns, in one sentence;
   - then, when it isn't obvious: why, the measured numbers, Twitch's
     behaviour, the limits;
   - and the arguments, only when their meaning isn't clear from the names.
3. **No comments inside a function's body.** Where a step needed explaining,
   either:
   - **the step becomes a small named function**, with its own comment
     above (preferred when the step is a few lines with a clear job); or
   - **the explanation moves into the function's comment**, as a numbered
     list of its steps.
4. **No comments at the end of a code line.** A constant's comment goes above
   it. A table's comment goes above the table, with one line per entry when
   the entries need it.
5. **No section banners** (`// ---- x ----`): a file that needs them is split.
6. **No commented-out code.**
7. **Nothing is lost.** Every fact in a comment today (measurements, bug
   numbers, Twitch's answers) is kept, moved above the function it explains.

### 5.2 Comment format

Recommended: JSDoc blocks (`/** … */`). Editors show them when the pointer is
over a function's name anywhere it's used, which plain `//` comments don't
give. For example:

```js
/**
 * Downloads `url` (body included), asking again after a pause when Twitch is
 * too busy (429/503) or the network fails or doesn't answer in time. Neither
 * means the file is gone, so moving on to another file would be wrong. Up to
 * 3 tries.
 * @returns {Promise<Response|null>} the last answer (found, missing, or still
 *   busy), or null if the network failed every time.
 */
async function fetchPatient(limiter, url, init) { … }
```

(Its text is today's comment above `fetchPatient` in `probe-resolver.js`,
moved into a JSDoc block.)

(`//` lines above functions would also meet the rules. That choice is §8,
question 2.)

### 5.3 Example: moving a comment out of a function

Before (today's `backOff` in `probe-resolver.js`):
```js
// Twitch is rate limiting or overloaded: fewer requests at once, and wait as
// long as it asks (Retry-After, at most 30 s) before trying again.
export const isBusy = (status) => status === 429 || status === 503;
let lastBusyLog = 0;
export async function backOff(limiter, response, attempt) {
  const slower = limiter.slowDown();
  if (Date.now() - lastBusyLog > 10000) { … log … }
  const asked = Number(response.headers && response.headers.get('Retry-After'));
  await sleep(Math.min(30000, asked > 0 ? asked * 1000 : 300 * (attempt + 1))); // same pace as other retries unless Twitch asks for more
}
```

The comment above describes `backOff` but sits above `isBusy`. `backOff`
itself has no comment, and part of its explanation is at the end of a line.

After:
```js
/** Whether Twitch's answer means "too busy" (rate limited or overloaded). */
export const isBusy = (status) => status === 429 || status === 503;

/** When the "too busy" line was last logged: at most one every 10 s. */
let lastBusyLog = 0;

/**
 * After a "too busy" answer: fewer requests at once, then a wait before
 * trying again. The wait is what Twitch asks for (Retry-After, at most
 * 30 s), or else the same pace as other retries: 300 ms × the attempt.
 */
export async function backOff(limiter, response, attempt) {
  const slower = limiter.slowDown();
  if (Date.now() - lastBusyLog > 10000) { … log … }
  const asked = Number(response.headers && response.headers.get('Retry-After'));
  await sleep(Math.min(30000, asked > 0 ? asked * 1000 : 300 * (attempt + 1)));
}
```

The code is unchanged; only the comments moved.

### 5.4 Keeping it that way (checked automatically)

- **ESLint core rules:**
  - `line-comment-position: above`;
  - `no-inline-comments`;
  - `no-warning-comments` off;
  - `no-empty` with `allowEmptyCatch`, so `catch {}` needs no comment
    inside.
- **`tools/check-comments.mjs`** fails the build on:
  - a comment line inside a function body;
  - a named function without a comment above.
- **Both run in `npm run lint:comments`** (and `npm run check`), on this
  computer only: not in the GitHub checks, like the tests.

### 5.5 Size of the work

- 662 functions to comment;
- about 720 comments to move out of function bodies or line ends;
- about 15 banners to remove by splitting files;
- on `dev-debugging`: another ~90 files, mostly `src/dev/` and the Dev page.

---

## 6. Code style and import rules

- **Prettier**: width 120, otherwise the defaults that match today's style
  (single quotes, semicolons, 2 spaces). It's applied to the whole repository
  in **one commit**, listed in `.git-blame-ignore-revs` so `git blame` skips
  it.
- **ESLint** (`eslint.config.mjs`), in `npm run lint` and the GitHub checks:
  - `no-unused-vars` and `no-undef`, with each bundle's globals;
  - `no-restricted-imports` per folder, so imports only go "down":

| Folder | May import |
|---|---|
| `common/` | `common/` only |
| `media/` | `common/`, `media/` |
| `hook/**` | `hook/**`, `common/`, `media/` |
| `hook/page-only/` | imported only by `hook/hook-page.js` (the worker must never get it; the build checks this today) |
| `store-worker/` | `store-worker/`, `common/`, `media/` |
| `ui/` | `ui/`, `common/`, `assets/icons` |
| `background/`, `bridge/` | own folder, `common/` |
| `pages/menu|welcome|page-parts` | `pages/`, `common/` |
| `dev/**`, `pages/dev/` | anything (dev-only) |
| anything else | never `dev/**` or `pages/dev/` (except the stubs) |

---

## 7. How to do it on both branches

The work goes in phases. Each phase is done on a branch from `main`, merged
into `main`, then **merged into `dev-debugging` right away**. After that comes
a dev-only commit for `dev-debugging`'s own files. Nothing else is worked on
until it's finished, so no new code lands in the old layout.

### Phase 0: prepare
- Both branches clean and pushed.
- Tag `before-reorg-main` and `before-reorg-dev`, so either branch can return
  to its starting point.
- Decide the questions in §8.
- Record the baseline:
  - build output;
  - test results: on `dev-debugging`, 282 tests with 4 failing;
  - the minified bundles, for comparison (see "Checks" below).

### Phase 1: tests in git, and tools
- Commit `test/` on `main`: `main`'s tests only, and the helper no longer
  imports dev code. Remove `/test/` from `.git/info/exclude`.
- Add `npm test`, and run it in the GitHub checks.
- Fix the 4 failing tests, or mark them with the reason.
- Move `scripts/` to `tools/`, and `check-version` to its own file.
- Add the ESLint and Prettier configs, **without** reformatting yet.
- On `dev-debugging`: merge, then commit the dev tests under `test/dev/`.

### Phase 2: moves and renames only
- Only `git mv`, import paths, `tools/build.mjs`, `manifest.json`, and the
  README's links. No code changes, so git recognises every file as moved:
  `dev-debugging`'s edits follow their files when merged.
- One commit per folder of §3.2, so each one is easy to check.
- **Check that nothing changed:** same tests passing; release bundles
  identical once minified (below).
- On `dev-debugging`, after the merge:
  - one commit moves the dev-only files into `src/dev/` and `src/pages/dev/`;
  - the three plan documents go to `docs/dev/`;
  - `read-export.mjs` goes to `tools/`.

### Phase 3: dev code out of `main`'s files (if §8 question 1 says so)

**Not done:** the answer to §8 question 1 was no. The trace calls stay on
`dev-debugging` only.

- The `trace(...)` calls from the 44 files move onto `main`, inside a check
  that the release build removes (`__VU_DEV_BUILD__` is already defined to
  `false` there).
- Afterwards `dev-debugging` only **adds** files to `main`, and merges stop
  conflicting.

### Phase 4: moving code between files, splits, wrong-way imports
- First, rerun the checks of §1.6 on the moved code, and read each folder
  for more code in the wrong place. Add what's found to §3.4.
- Do the moves of §3.4, one commit per group:
  - new library files;
  - dissolve `shared/constants.js`;
  - the saved-audio client;
  - renames;
  - the rest.
- Split the files of §1.4 (`probe-resolver`, `playlist-handler`,
  `background`, `save-jobs`, …).
- `aac-wasm.js` gets its logger passed in.
- Turn on the import rules of §6.
- On `dev-debugging`: merge.
  - **The biggest risk is here:** `playlist-handler.js` has 264 dev-only lines
    that must be spread over the new files by hand. Phase 3 removes most of
    that work.
  - Then split `findings.js`, `store-tools.js`, `dev.js` and `dev-tabs.js`.

### Phase 5: comments
- **5a, moving comments:** above each function, out of bodies and line ends.
  One commit per folder, on `main` then on `dev-debugging`'s own files.
  - **Check that no code changed:** the minified bundles are identical, since
    minifying drops comments.
- **5b, steps that become functions** (§5.1, rule 3):
  - each extracted step goes to the file of its topic (§2, rules 8–11), which
    may be another file or a new one;
  - this changes code, so it is checked by the tests, not by the minified
    comparison;
  - separate commits from 5a.
- Turn on the comment checks (§5.4).

### Phase 6: formatting
- Prettier on everything: one commit per branch, added to
  `.git-blame-ignore-revs`.
- The minified bundles must again be identical.

### Phase 7: documents
- Write `docs/ARCHITECTURE.md`.
- Correct the README map, and replace it with a link.
- Merge the release steps into `docs/RELEASE.md`, updated:
  - `package-lock.json`;
  - listed-only AMO upload;
  - the signed `.xpi` on GitHub.

### Checks after every phase
- `npm run build`, then `verify-bundles` (already part of the build).
- `npm test`: the same results as the baseline, or better.
- `npm run lint`: `web-ext lint` 0/0, ESLint and the comment check clean.
- **Minified comparison:** build the release bundles minified, before and
  after. Phases 2, 5a and 6 change no code, so they must give **identical**
  output; any difference is looked at before going on. Phases 3, 4 and 5b
  change or move code on purpose (moving a function to another file can also
  reorder the bundle), so they are checked by the tests and by hand.
- **By hand, after phases 2 and 4**, in Firefox and Chrome:
  - a muted VOD unmutes;
  - the counter and panel work;
  - "Check now" runs an auto-save;
  - the Back up page opens;
  - the Dev page opens (dev build).

---

## 8. Questions to settle before starting

Answers: 1 no (trace calls stay dev-only), 2 JSDoc `/** */`, 3 width 120,
4 change the built paths, 5 keep them in `docs/dev/`.

1. **Dev trace calls on `main` (phase 3)?**
   - Yes: `main`'s source gets ~100 `trace(...)` lines. The release build
     strips them; the build's existing check proves the release bundle holds
     no dev code. Then `dev-debugging` only adds files, and merges stop
     conflicting.
   - No: the rule "no dev features on main" stays as written, and every
     future change to those 44 files may conflict.
   - Recommended: yes. Trace calls aren't a feature users see, and this
     removes most of the merge work, now and later.
2. **Function comments:** JSDoc `/** */` (recommended: shows in the editor)
   or `//` lines.
3. **Line width:** 120 (recommended) or 100.
4. **Built file paths** (§4): change them (recommended) or keep
   `dist/*/src/hook.js`.
5. **Plan documents on `dev-debugging`** (`PLAN.md` and the two Dev-page
   ones): keep them in `docs/dev/`, or delete the ones that are done.

## 9. Out of scope

- Any change to what the extension does. 3.1.0's features come after.
- A version bump: none until you ask.
- Saved data, storage keys, message names, backup format: see §2, rule 6.
