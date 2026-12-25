# How the extension is built

How the code is organised. For what the extension does and how to use it, see
the [README](../README.md); for releasing, [RELEASE.md](RELEASE.md).

- [Where the code runs](#where-the-code-runs)
- [The repository](#the-repository)
- [`src/`, folder by folder](#src-folder-by-folder)
- [Unmuting a VOD](#unmuting-a-vod)
- [Saved audio](#saved-audio)
- [Auto-save](#auto-save)
- [How the parts talk](#how-the-parts-talk)
- [Building](#building)
- [Rules for the code](#rules-for-the-code)
- [Checks](#checks)
- [The `dev-debugging` branch](#the-dev-debugging-branch)

---

## Where the code runs

Each top-level folder of `src/` is one place where code runs. Each place gets
its own bundle, built by `tools/build.mjs` from one entry file.

| Bundle (in `dist/*/`) | Entry file | Runs in |
|---|---|---|
| `hook.js` | `src/hook/hook-page.js` | Twitch's page (`www`, `m` and `player.twitch.tv`), MAIN world, at `document_start` |
| (a string inside `hook.js`) | `src/hook/hook-worker.js` | Twitch's player worker: the page's hook wraps `Worker` and starts its copy there first |
| (a string inside `hook.js`) | `src/store-worker/store-worker.js` | the storage worker: a worker the page starts on twitch.tv's origin |
| `ui.js` | `src/ui/ui.js` | Twitch's page, MAIN world: the counter, panel, seek bar and the full pages |
| `bridge.js` | `src/bridge/bridge.js` | Twitch's page, the extension's isolated world (content script) |
| `background.js` | `src/background/background.js` | the background: a service worker in Chrome, an event page in Firefox |
| `pages/menu/menu.js` | `src/pages/menu/menu.js` | the toolbar menu (popup) |
| `pages/welcome/welcome.js` | `src/pages/welcome/welcome.js` | the welcome page, shown once after install |
| `aac-encoder.js` | (copied from `node_modules`) | the WebAssembly AAC encoder, started by the storage worker where WebCodecs can't encode AAC |

The hook runs twice in a Twitch tab: in the page and in the player worker.
Both copies share `src/hook/hook-core.js`. Only the page's copy has
`src/hook/page-only/`: backups, auto-save, starting the worker copy and the
storage worker, and the line to `bridge.js`.

The MAIN-world scripts can't use the extension's APIs. `bridge.js` is their
line to the extension: settings, the menu's requests, auto-save.

## The repository

```
src/                   the extension's code (below)
assets/icons/          the extension's icons (16, 32, 48, 128 px)
assets/art/            logo sources, store images and screenshots (not shipped)
tools/                 build.mjs: builds dist/ (npm run build, npm run dev);
                         its parts are in build/ (below, "Building")
                       verify-bundles.mjs: boots the bundles in a fake page and
                         player worker (run by the build)
                       check-version.mjs: the version is the same everywhere
                       check-comments.mjs: the comment rules (npm run lint:comments)
                       read-export.mjs: reads a Dev page export (dev-debugging)
docs/                  ARCHITECTURE.md (this file), RELEASE.md, STORE_LISTING.md;
                       dev/: the dev version's plans (dev-debugging)
.github/workflows/     build and lint on every push to main and every pull request
manifest.json          the manifest (Manifest V3), for Chrome and Firefox
package.json           npm scripts; package-lock.json pins the tools
eslint.config.mjs      ESLint, with the import rules (below)
.prettierrc.json       Prettier: width 120; .prettierignore leaves Markdown out
.git-blame-ignore-revs formatting-only commits, skipped by git blame
web-ext-config.mjs     web-ext (lint, run)
README.md, CHANGELOG.md, PRIVACY.md, LICENSE
```

`test/` (unit tests, `npm test`) is kept locally and not committed on `main`;
on `dev-debugging` it is committed (`test/README.md` describes it). The build
writes `dist/`; it is not committed.

## `src/`, folder by folder

```
background/            background.js registers every listener; auto-save:
                       when (auto-save-schedule), one run (auto-save-run), which
                       VODs (channel-vods), which tab (work-tab), results and
                       badge (run-results), streams that just ended
                       (stream-end-watch), followed channels, VODs left alone,
                       the menu's requests: saved audio (menu-requests),
                       deletions with undo (delete-later), VODs asked for
                       (save-asked), recent activity (activity)
bridge/                bridge.js: settings to the page, the menu's requests and
                       auto-saves to the page, backup settings back
hook/                  hook-core.js (page and worker), hook-page.js, hook-worker.js
  base/                state shared by the hook, its log, names used in log
                       lines, timed downloads
  player/              the player's requests: playlists, muted segments, the
                       SSAI playlist swap, messages between hook instances
  recovery/            finding each muted part's sound: which file and quality,
                       in which order, how many requests at once; saving it
                       and making it smaller; what the UI is told
  saved-audio/         the hook's side of saved audio and of the deleted-files
                       cache (asks the storage worker)
  page-only/           only in the page: starting the worker hook and the
                       storage worker, auto-save, backups, the page's side of
                       bridge.js, the viewer's login and followed channels
store-worker/          the storage worker: owns the IndexedDB (saved audio,
                       deleted files, backups, compression)
  aac/                 encoding to AAC: WebCodecs, or the WebAssembly encoder;
                       a watchdog for encoders that stop answering
ui/                    the counter, panel, seek bar, skip-muted, diagnostics
  full-pages/          the extension's pages inside twitch.tv: backup, work tab
pages/                 the extension's own pages
  menu/                the toolbar menu, one file per tab; the parts of the
                       two big ones are in auto-save/ and saved/, where the
                       *-model.js files are pure (what to show)
  welcome/             the first-run page
  page-parts/          shared: lists that redraw only what changed, action
                       menus, filters, dialogs, requests
  dev/                 the Dev page (dev-debugging only)
dev/                   dev-debugging only: the developer tools (below)
common/                library, any bundle: settings defaults, messages, Twitch
                       names, files and API, formats, timing, saved-audio format
media/                 library, the hook and the storage worker: MPEG-TS, ADTS,
                       fragmented MP4, deflate (pure: no state, no browser APIs)
```

Each file starts with a short header saying where it runs and what it is
for.

## Unmuting a VOD

Written in full at the top of `src/hook/hook-page.js`. In short:

1. `hook/player/playlists.js`: in each VOD playlist, the muted files
   (`123-muted.ts`) get their original names back (`123.ts`). The playlist is
   returned at once, so the video doesn't wait.
2. `hook/player/segments.js`: when the player asks for such a file, its sound
   comes from the first of these that works (`hook/recovery/sound-sources.js`,
   `quality-order.js`): the original in this quality, the saved copy, the
   original in another quality (only its sound, spliced in by `src/media/`),
   and last the muted file, so playback never breaks.
3. `hook/recovery/`: meanwhile every muted part is checked, a few requests at
   a time (`request-limits.js`, `check-order.js`). The UI hears the results
   over a BroadcastChannel (`ui-updates.js`), and what can be saved is saved
   (`save-parts.js`).

## Saved audio

Saved audio lives in **twitch.tv's** browser storage, not the extension's: an
IndexedDB named `vod-unmuter` (`store-worker/database.js` lists its stores).
So it stays when the extension is removed or reinstalled, and backups are
for moving it or clearing site data. The settings are deleted with the
extension, so `bridge.js` keeps a copy in twitch.tv's localStorage
(`common/settings-copy.js`), offered back after a reinstall.

Only the storage worker opens that database. It is a worker the page starts
on twitch.tv's origin (`hook/page-only/store-relay.js`). Hook instances ask
it through a MessagePort (`hook/saved-audio/store-client.js`,
`common/storage-requests.js`). Compressing to AAC runs there too
(`store-worker/compress-db.js`, `aac/`), away from the player.

The extension's pages can't read twitch.tv's storage. The menu asks a Twitch
tab, through the background and `bridge.js`. With no Twitch tab open, the
background opens its own (`background/work-tab.js`) and closes it after.

The extension's own storage holds the rest:

- `storage.sync`: the settings (`common/settings-defaults.js`) and the
  auto-save channels, with each one's own options (`channelRules`);
- `storage.local`: auto-save's state, results, recent activity and followed
  channels, and the deletions that can still be undone;
- `storage.session` (`storage.local` where a browser has none): short-lived
  state of the background and the menu's caches.

## Auto-save

Written in full in `src/background/background.js`. Every 20 minutes, and
right after a stream on the list ends, the background picks the VODs that may
still have their originals (`channel-vods.js`). It then asks a Twitch tab to
save them: one already open, or its own (`twitch.tv/robots.txt#vod-unmuter-work`).
The page saves them without playing them (`hook/page-only/auto-save-runner.js`).

## How the parts talk

Every message name is in `src/common/messages.js`, grouped by the four ways
the parts talk:

1. **Extension messages** (`runtime.sendMessage`): menu, background and
   `bridge.js`.
2. **Storage actions**: the menu's and auto-save's requests, which the page
   answers.
3. **Window messages** between `bridge.js` and the page's scripts.
4. **The BroadcastChannel** `vod-unmuter`, inside Twitch's pages: every hook
   instance (page, player workers, other tabs) and the UI.

## Building

`npm run build` (`tools/build.mjs`) bundles each entry with esbuild,
unminified. It then copies the pages, icons and the AAC encoder (with its
licenses, in `dist/*/licenses/`) into `dist/chrome/` and `dist/firefox/`.
The two builds differ only in `manifest.json`. It also makes the zips for
the stores and a source zip for addons.mozilla.org's review, and prints each
bundle's size and its change since the previous build.

`npm run dev` is watch mode: one build, then a rebuild after each change
(about 50 ms), with Firefox opened by web-ext, which reloads the extension
when `dist/` changes (`npm run dev:chrome`: Chrome; `npm run watch`: no
browser). `node tools/build.mjs --help` lists the options (one browser
only, no zips).

| File in `tools/build/` | Its part |
|---|---|
| `config.mjs` | what is built: the bundles, copied files, third-party files, browsers |
| `bundler.mjs` | esbuild, one context per bundle kept between rebuilds |
| `checks.mjs` | the checks below |
| `output.mjs` | writes `dist/<browser>/` (only the files that changed) and the source zip |
| `zip.mjs` | zips with Node's zlib, the same zip for the same files |
| `report.mjs` | the sizes printed after a build |
| `watch.mjs` | watch mode, and starting the browser |

Values that change with each edit (the build's name, the worker bundles
carried inside `hook.js`) are filled in after bundling. That keeps the
esbuild contexts' settings fixed, so rebuilds stay incremental, and gives
the same code as esbuild's own `define`.

The build stops when:

- the worker's copy of the hook contains anything from `hook/page-only/` or
  `ui/`;
- the page's hook imports `store-worker/` instead of asking the storage
  worker;
- a file under `src/` is in no bundle;
- a source isn't strict UTF-8 (Chrome won't load it), or the manifest's
  description is too long for the Chrome Web Store;
- the bundles don't boot in a fake page and worker (`tools/verify-bundles.mjs`).

Each bundle is wrapped in a guard, so it runs once per page or worker.

## Rules for the code

**Imports only go down**: an entry, then its own folder, then the libraries.
`eslint.config.mjs` checks it:

| Folder | May import |
|---|---|
| `common/` | `common/` |
| `media/` | `common/`, `media/` |
| `hook/` | `hook/`, `common/`, `media/`; only `hook-page.js` imports `hook/page-only/` |
| `store-worker/` | `store-worker/`, `common/`, `media/` |
| `ui/` | `ui/`, `common/` |
| `background/`, `bridge/` | own folder, `common/` |
| `pages/` | `pages/`, `common/` |

**Names:** every file name is unique in the project, and says its job (no
`utils`, `helpers`, `constants`). Code goes to the file of its topic. What
users' data depends on is never renamed: storage keys, IndexedDB database and
store names, message and channel names, the `#vod-unmuter-…` page addresses,
the backup format and the Firefox add-on id.

**Comments** (`tools/check-comments.mjs` checks the first four):

1. Each file opens with a header of at most five lines: what the file is for,
   and anything every function in it shares.
2. Every function has a JSDoc comment (`/** … */`) directly above it,
   arrow functions given a name included (inline callbacks don't need one).
   It says what the function does or returns in one sentence; then, when it
   isn't obvious, why, the measured numbers, Twitch's behaviour and the
   limits; and the arguments, when their names don't say it.
3. No comments inside a function's body, except the JSDoc of a function
   defined there. A step that needs explaining becomes a small named
   function, or the explanation goes in the function's comment as a
   numbered list of its steps.
4. No comments at the end of a line: a constant's or a table's comment goes
   above it.
5. No section banners (a file that needs them is split), and no
   commented-out code.

**Formatting:** Prettier (`npm run format`), width 120. Markdown is left as
written.

## Checks

| Command | What it does |
|---|---|
| `npm run lint` | build (with its checks), Mozilla's add-on linter on `dist/firefox`, ESLint |
| `npm run lint:comments` | the comment rules |
| `npm test` | the unit tests (`test/`, local) |
| `npm run check` | all three: run it before a commit |
| `npm run check-version` | the version is the same in every file |

GitHub's workflow (`.github/workflows/build.yml`) runs `check-version` and
`lint` on every push to `main` and every pull request, and keeps the zips.
The tests and the comment rules run locally only.

## The `dev-debugging` branch

`dev-debugging` is `main` plus developer tools: a Dev page, traces and
records of what auto-save did. `main` is merged into it after every change.
Most of its own code lives in `src/dev/` and `src/pages/dev/`; its trace calls
stay inside `main`'s files there. Its release build leaves the tools out, and
its `docs/dev/` describes them. Releases are cut from `main`, never from
`dev-debugging`.

The rest of this section is on `dev-debugging` only.

```
src/dev/
  analysis/            pure: reads a log or an export (summaries, findings,
                       rules); used by the storage worker, the Dev page, the
                       background and read-export.mjs
    findings/          what is wrong, one file per group of rules
  collect/             records what happens, one folder per place the code runs
    background/        background-tools.js, the mute watch, exports, records
    hook/              hook-tools.js, the dev log, request counts, traces
    page/              page-tools.js
    store-worker/      store-tools.js, the dev log's database (dev-db.js)
src/pages/dev/         the Dev page: dev.html, dev.js
  kit/                 charts, graphs, zip, the page's own UI parts
  data/                loading the live data or an export, exporting
  tabs/                one file per tab (*-tab.js)
```

**Two builds.** `npm run build` writes the release builds (`dist/chrome/`,
`dist/firefox/`) and the dev version (`dist/chrome-dev/`, `dist/firefox-dev/`,
and `-dev` zips). The dev tools come in through the `*-tools.js` modules of
`src/dev/collect/`, which the main folders import only for what they do. The
release build replaces those modules with empty ones and leaves out the Dev
page. It then checks that no dev file or tool is left (`checkNoDevTools`).
This is in `tools/build/dev-version.mjs`; `npm run dev` builds and opens
the dev version (`--target firefox-dev`).
`__VU_DEV_BUILD__` tells the code which build it is in; unbundled (in the
tests), the install type decides.

**Imports.** On this branch, `hook/`, `store-worker/`, `ui/`, `background/`,
`bridge/` and `pages/` may import `src/dev/`; `common/` and `media/` may not.

**Tests.** `test/` is committed here: `main`'s unit tests, `test/dev/` for the
dev tools, and browser tests (`test/README.md`). They run locally, not on
GitHub.
