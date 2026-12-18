# Twitch VOD Unmuter

A browser extension for Chrome and Firefox that brings back the sound in the
muted parts of Twitch VODs, and can save that sound so a VOD stays unmuted
after Twitch deletes it.

- 🔊 **Unmutes VODs** using the original audio Twitch still stores
- 🎚️ **Uses every quality as a backup**: if the quality you watch lost a part,
  the sound is borrowed from another quality
- 💾 **Saves the sound for later**, because Twitch deletes the originals,
  often within a day of the stream, compressed (up to −70%) with a storage limit you set
- 📺 **Auto-saves channels you choose**, even VODs you haven't opened, and
  live streams as they're muted
- 🟢 **Green seek bar** and a **counter next to the ⚙️ button**, with details
  on where each part's sound comes from

---

## Contents

- [Install](#install)
- [Using it](#using-it)
- [Settings](#settings)
- [Saved audio](#saved-audio)
- [Auto-save channels](#auto-save-channels)
- [How it works](#how-it-works)
- [How long Twitch keeps the original audio](#how-long-twitch-keeps-the-original-audio)
- [Other ways to get the audio back](#other-ways-to-get-the-audio-back)
- [Privacy](#privacy)
- [Troubleshooting](#troubleshooting)
- [Project files](#project-files)

---

## Install

Firefox: each [release](https://github.com/noahbds/vod-unmuter-extension/releases/latest)
has an `.xpi` signed by Mozilla; open it in Firefox to install it.

To build it yourself (needs [Node.js](https://nodejs.org) 22 or newer):

```bash
npm ci
npm run build
```

This creates, in `dist/`:

| File | Use |
|---|---|
| `dist/chrome/` | Chrome, Edge, Brave, Opera: *Load unpacked* |
| `dist/firefox/` | Firefox: *Load Temporary Add-on* |
| `twitch-vod-unmuter-chrome-3.1.0.zip` | Upload to the Chrome Web Store |
| `twitch-vod-unmuter-firefox-3.1.0.zip` | Upload to addons.mozilla.org |

The two builds differ only in `manifest.json` (Chrome runs the background
script as a service worker, Firefox as a background page).

It also builds the **dev version**: `dist/chrome-dev/`, `dist/firefox-dev/`
and `twitch-vod-unmuter-<browser>-<version>-dev.zip`. It is the same
extension, named "Twitch VOD Unmuter (dev)", with its developer tools on: the
**Dev page** (button in the menu) with a detailed technical trace of each
VOD (checks, every Twitch request, splicing, saving), the auto-save runs, the
request counts, and **Export…** (a ZIP: one folder per VOD, one file per
step). The release builds leave all that out. Load the dev version instead of
the release one, not next to it: both would work on the same Twitch tabs.

### Chrome, Edge, Brave, Opera

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `dist/chrome` folder.

After you change the files, run `npm run build` again, click the reload ↻
icon on the extension, then reload your Twitch tabs.

### Firefox (140 or newer)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `dist/firefox/manifest.json`.

Firefox removes temporary add-ons when it restarts. To keep your own build
installed, use Firefox Developer Edition or Nightly with
`xpinstall.signatures.required` set to `false` in `about:config`. (Signing it
yourself on [addons.mozilla.org](https://addons.mozilla.org/developers/)
needs another add-on id in `manifest.json` first: this one belongs to the
published add-on.)

### Developing

`npm install` (once) gets Mozilla's [web-ext](https://github.com/mozilla/web-ext)
tool, then:

```bash
npm run start:firefox   # build, then open Firefox with the extension loaded
npm run start:chrome    # same in Chrome
npm run lint            # build, then Mozilla's add-on linter on dist/firefox, then ESLint
npm test                # the unit tests (test/: on dev-debugging only, not on main)
npm run lint:comments   # the comment rules (tools/check-comments.mjs, two ESLint rules)
npm run check           # lint, the comment rules and the tests: run before a commit
```

The browser reloads the extension whenever `dist/` changes: after editing
`src/`, run `npm run build`. Settings for web-ext are in `web-ext-config.mjs`.
GitHub Actions builds and lints every push and pull request
(`.github/workflows/build.yml`) and keeps the zips as a download. Tests
run locally only: `test/` is tracked on dev-debugging, not on main.

### Releasing

1. Bump the version (`manifest.json`, `package.json`, `package-lock.json`,
   the zip names above, a `CHANGELOG.md` heading) and run `npm run lint`.
2. Firefox: upload `twitch-vod-unmuter-firefox-<version>.zip` to the add-on
   on addons.mozilla.org with **Upload a New Version**. At its first step,
   check that **On this site** is chosen: the page may pre-select *On your
   own* (self-distributed, "Self") after an upload done that way. Once
   Mozilla approves it, download the signed `.xpi` from that version's page.
3. Chrome: upload `twitch-vod-unmuter-chrome-<version>.zip` to the Chrome Web
   Store.
4. Make the GitHub release with the three zips and the signed `.xpi`.

Don't sign a version as self-distributed (*On your own*, or
`web-ext sign --channel unlisted`): AMO users don't get it, and a version
number is accepted once per add-on ("version already exists"), so that
number can then never be published on addons.mozilla.org (3.0.1 and 3.0.2
were lost this way).

---

## Using it

Open any VOD. Nothing else to do: muted parts play with sound whenever it can
still be found.

**Counter** (in the player's control bar, left of ⚙️):

| You see | Meaning |
|---|---|
| ⟳ `34%` | Checking the muted parts (the video already plays meanwhile) |
| 🔇 `34%` (red) | Still checking, but a sample spread over the whole VOD found nothing: the sound looks deleted in every quality |
| 🔊 `182 / 182` (green) | Every muted part is unmuted |
| 🔊 `150 / 182` (yellow) | Some parts can't be unmuted any more |
| 🔇 `0 / 182` (red) | Twitch deleted the sound of every muted part |

While checking, hovering the counter shows the progress, an **early
estimate** (from 24 segments spread over the VOD, ready in a few seconds) and,
for streams that ended more than 32 hours ago, a reminder that Twitch has
usually deleted the originals by then.

Opening a VOD again is much faster: files Twitch already deleted are
remembered and not checked again (a VOD with 1,026 muted segments, all
deleted: 85 s the first time, 2 s the next).

For a stream that ended **more than 36 hours ago**, if none of those 24
segments has its sound left, the rest isn't checked one by one: none of the 71
VODs we measured that old had any original left. It takes a few seconds
instead of a minute or more (205 muted segments: 24.5 s → 7.9 s), and the
panel says so. Any part you play is still checked at that moment.

Hover the counter (or click it to keep it open) for:
- a **verdict** when something is still muted, e.g. "Twitch deleted the
  original sound of 205 parts: the stream ended 12 days ago…", with a
  **Why?** link and a button to auto-save that channel's next VODs;
- the quality you're watching and how many parts were unmuted,
- how many used another quality or your saved copy,
- the **saved on this computer** status, with a button to delete it,
- the list of every muted part of the VOD (click any part to jump the player
  to it; press `Escape` to close the panel). Its dot is green when the sound
  is restored, **purple** once the whole part is also saved on this computer,
  and red when it's still muted.

**Seek bar:** Twitch's red marks are replaced by **green** (sound restored),
**red** (still muted) and **yellow** (not checked yet: network problem,
retried automatically). The part you've already watched is drawn lighter.
Hovering a red part tells **why** it's still muted. Hover one to see its time, its length and **where its
sound comes from**:

| Source | Meaning |
|---|---|
| 🟢 Original *Source* file | Twitch still has the unmuted file for the quality you watch |
| 🟢 Twitch's unmuted backup | A spare unmuted copy Twitch kept next to the muted file |
| 🔵 Sound from the *720p60* version | Deleted in your quality, still in another one. Only the sound is borrowed; the picture stays in your quality |
| 🟣 Saved copy on this computer | Saved by the extension earlier, while Twitch still had it |

---

## Settings

Click the extension's icon in the toolbar.

| Setting | Default | What it does |
|---|---|---|
| **Restore muted audio** | On | The main switch. Takes effect when the VOD is reloaded |
| **Counter in the player** | On | The counter next to ⚙️ |
| **Green seek bar** | On | Recolors muted parts and shows details on hover |
| **Skip parts that stay muted** | Off | Automatically jumps the player past muted parts whose sound Twitch already deleted |
| **Save audio for later** | On | Keeps the sound of muted parts on this computer (see below) |
| **What to save** | Whole VOD | *Whole VOD*: every part that can still be unmuted, in the background. *Parts ahead of me*: only parts ahead of where you are. Nothing behind the player's position is downloaded (saving starts from it, nearest first). Once you've played 20 s at a position, saved copies of every part before it (watched or skipped) are removed; your furthest position is remembered per VOD |
| **Saved quality** | High | *Original*: lossless. *High*: 96 kbps. *Small*: 64 kbps. See [compression](#compression) |
| **Storage limit** | 5 GB | 250 MB to 5 GB, or no limit. When full, the oldest saved VODs are deleted first |
| **Delete saved audio after** | 60 days | 7 days, 30 days, 60 days, 6 months or never. Twitch keeps VODs at most 60 days |
| **Auto-save channels** | none | Channels whose new VODs are saved without playing them. See [below](#auto-save-channels) |
| **Channels I follow** | Off | Also auto-saves every channel you follow on Twitch. See [below](#auto-save-channels) |
| **Open a Twitch tab if needed** | On | Lets auto-save open a small background Twitch tab when none is open |

---

## Saved audio

Twitch deletes the original audio of muted parts **from minutes to several
weeks after the stream, depending on the channel** (see [the
measurements](#how-long-twitch-keeps-the-original-audio)).
After that, the only way to hear those parts is a copy saved before.

**What gets saved:** only the sound of the muted parts, never the video. For
each muted part, the extension downloads the smallest file that still has the
original with full-quality sound:

| Twitch quality | File size (10 s) | Its sound |
|---|---|---|
| audio_only | 0.27 MB | Full quality: identical to Source |
| 480p / 720p / Source | 1.8 / 4.3 / 10.5 MB | Full quality: identical to Source |
| 360p | 0.9 MB | Much lower (≈ 67 kbps) |
| 160p | 0.4 MB | Much lower (≈ 50 kbps) |

So it tries audio_only first, then 480p, 720p, Source, and 360p only as a
last resort. 160p isn't tried unless you watch in 160p: in 872 tries on 69
VODs, it was always deleted too. When Source has lost a part, 480p isn't
asked: it never had it either. Measured: 40 muted segments saved in 2 seconds
for 10.8 MB of download. The same order is used when borrowing sound during
playback, and the tooltip says when sound comes from 360p or 160p.

### Compression

Saving happens in two steps, so it never slows down what you're watching:

1. **While saving:** the original sound is stored losslessly compressed
   (deflate, about −13% to −20%).
2. **In the background, a few seconds later:** with *High* or *Small* quality,
   it's re-encoded to a lower bitrate with the browser's own AAC encoder
   (WebCodecs). Firefox has none: there it's FFmpeg's AAC encoder, built to
   WebAssembly (see [below](#aac-in-firefox)), and only used for this.

| Saved quality | Size per muted minute | Notes |
|---|---|---|
| Original | 1.1–2.4 MB | Lossless. Streams use 160 to 320 kbps audio, so size varies |
| **High** (default) | **≈ 0.75 MB** | 96 kbps. Measured: a 323 kbps stream went from 10.4 MB to 3.0 MB (−71%) |
| Small | ≈ 0.5 MB | 64 kbps |

Re-encoding is seamless: AAC encoders add about 44 ms of silence at the start
of every encode, which would leave a gap every 10 seconds. The extension
encodes each segment with the end of the previous one in front of it and the
start of the next one behind it (AAC frames overlap: a segment's last frame
also carries the next one's start), and cuts exactly at the segment's start
and end. Around a muted stretch, the parts before and after play from Twitch
and aren't saved: saving keeps the last 8 AAC frames of the part before it
and the first 3 of the part after it (a few KB) for this. The encoder's delay is measured on your machine the first time.
Tested result: the restored sound is in sync to the sample, with no dip at the
joins (between two compressed parts: 37–40 dB signal-to-noise at 96 kbps in
Firefox, 21–26 dB in Chrome).

Older uncompressed saves are compressed the next time you open that VOD.

#### AAC in Firefox

Firefox's WebCodecs decodes AAC but can't encode it. There, compressing uses
FFmpeg's AAC encoder built to WebAssembly, from
[@mediabunny/aac-encoder](https://www.npmjs.com/package/@mediabunny/aac-encoder)
(MPL-2.0; FFmpeg is LGPL-2.1: licenses in `licenses/aac-encoder/`). Its file,
`aac-encoder.js` (0.9 MB), is shipped unchanged and only loaded the first
time something is compressed, in a worker of its own that stops when
compressing is over. Speed: 30 seconds of stereo in about 0.5 s. A browser
with neither (no WebCodecs AAC decoder) keeps saves lossless (*Original*,
1.1–2.4 MB per muted minute), and the popup says so.

### Storage limit

Set in the popup (default 5 GB). When a new save doesn't fit, the **oldest
saved VODs are deleted first**. If the VOD you're watching doesn't fit on its
own, saving stops and the counter's panel says so. Compression frees space, so
saving resumes by itself when it can.

**When it's saved:** whenever you open a VOD while Twitch still has the
originals, so the sooner after the stream the better. The extension can't save
a VOD you never opened in time.

**Where it's saved:** in your browser's storage for `twitch.tv` (IndexedDB),
on this computer only.

- Removing or reinstalling the extension **doesn't** delete it.
- Clearing your browser data / cookies for twitch.tv **does**: keep a backup
  (see below) if you do that.
- Private / incognito windows don't keep it.
- It's separate per site: `www.twitch.tv` and `m.twitch.tv` each have their
  own.
- Saves from 1.x aren't read anymore (2.0 to 2.1.0 converted them). If 1.x
  left some in twitch.tv's storage, they're deleted the first time you open
  a Twitch page.

**Managing it:**
- In the **player**: hover the counter → *Saved on this computer* → *Delete
  saved audio for this VOD*. *Save it again* undoes that.
- In the **popup**, *Saved* tab: saved VODs grouped by channel (with a total and **Delete
  channel**). Each one says how much is saved and why the rest isn't (e.g.
  "94 / 108 parts saved · 14 deleted by Twitch before saving"), with buttons
  to **📌 pin** it (never deleted automatically), **⤓ export** it, or **✕**
  delete it. **Delete all** and **Back up…** are at the top. It opens
  instantly, with no Twitch tab: the extension keeps a copy of the list
  (details only, no audio), which Twitch pages update when saved audio
  changes ("Updated 5 min ago"). Deleting, pinning or compressing with no
  Twitch tab open opens the extension's own small twitch.tv tab for a moment
  (see *Where it runs* below).
- Saves older than your **Delete saved audio after** setting are removed
  automatically.

### Backup and moving to another browser

Saved audio exists only in this browser, and it's the only copy left once
Twitch deletes the originals. **Back up…** in the popup (or *Export to a
file* in the counter's panel) opens a page on twitch.tv where you can:

- **Export:** pick VODs and download them as one `.vodunmuter` file (same size
  as in storage, e.g. 31 MB for 253 segments).
- **Import:** load a `.vodunmuter` file, in this browser or another one
  (Chrome ↔ Firefox works). Segments already saved are kept as they are.
  Imported VODs count as saved on the import day for *Delete saved audio
  after*. VODs open in other tabs use the imported sound right away.
- **Compress lossless saves:** re-encode them to your *Saved quality*.

The page is `https://www.twitch.tv/robots.txt#vod-unmuter-backup`: it has to be
on twitch.tv because that's where the audio is stored.

---

## Auto-save channels

Add channels in the popup (name, `@name` or a twitch.tv link). Every 20
minutes the extension looks for VODs from those channels that are **live or
ended less than 7 days ago**, and saves their muted parts without you
playing them.

- **Urgent VODs first:** how long Twitch keeps the sound depends on the
  channel. The extension remembers it, and starts each run with the channels
  that lose it fast.

- **Older VODs:** on some channels Twitch keeps its "-unmuted" backups for
  weeks. So VODs from 36 hours to 7 days old are checked once
  too, at most 2 per run (the menu's "Check now" takes them all). One with
  nothing left costs a sample of 24 parts.

- **VODs it leaves alone:** one whose saved audio you deleted, and one you
  already watched whole (at least 90% of it really played, in one go or
  several; jumping to the end doesn't count). Even for "Check now", and
  whatever Twitch mutes later. *Save it again* on a deleted VOD's page brings
  it back. Opening such a VOD yourself still saves it as usual.

- **Right after a stream ends:** Twitch mutes a VOD a few minutes after its
  stream ends (not while it's live), and can delete the originals of muted
  parts from minutes to hours later. So while one of your channels is live,
  and for 3 hours after its stream ends, the extension asks Twitch's API
  every 2 minutes how much of the VOD is muted (one small request, no Twitch
  tab), and saves new muting at once instead of at the next 20-minute run.
  Nothing runs while the computer is asleep: a stream that ends then is
  saved when it wakes up.

- **Where it runs:** in a Twitch tab, because Twitch only gives the original
  files to www.twitch.tv pages and saved audio lives in twitch.tv's storage.
  If no Twitch tab is open, it opens `twitch.tv/robots.txt` (Twitch's
  smallest page) in the background, and closes it when done. That tab shows
  a VOD Unmuter page: what it's saving, progress, what was saved, and why the
  tab is open. Turn off *Open a Twitch tab if needed* to only use tabs you
  already have open.
- **Firefox: "Allow" button.** Firefox lets you refuse or take back the
  extension's access to twitch.tv. Without it nothing works, so the menu shows
  an **Allow** button at the top until access is given.
- **Channels I follow** (off by default): also auto-saves every channel you
  follow on Twitch. The list is read with your Twitch login, the same way
  Twitch's own Following page reads it, every 6 hours (and on **Check
  now**, at most every 5 minutes), and kept in
  the extension's storage on this device. Unfollowed channels are dropped at
  the next read. The popup shows how many you follow and the ones with a
  recent VOD. Channels you added by hand stay in their own list. Past 100
  followed channels, Twitch only gives the rest to its own site: the
  extension then reads them from an open Twitch tab (until then, the 100 most
  recently followed are auto-saved).
- **Subscriber-only VODs:** saved if you're logged in to Twitch in this
  browser with a subscribed account, the same way the player gets access.
  Without a subscription, they're saved if
  [TwitchNoSub](https://github.com/besuper/TwitchNoSub) is installed: auto-save
  asks TwitchNoSub for the VOD's playlist, the same way it opens the VOD in the
  player. On Chrome this needs TwitchNoSub's newer code (from its GitHub
  page): its 0.9.3 release for Chrome loads its code from the web, which
  VOD Unmuter won't run.
- **Suggestions:** channels whose VODs you saved but don't auto-save show as
  "+ channel" buttons. The counter's panel also offers to auto-save a channel
  when its VOD's originals are already gone.
- **Notifications** (off by default): one when auto-save saves a VOD, or
  can't (error, storage limit).
- **Toolbar icon:** shows "…" while auto-save runs, "!" when something needs
  attention (details in the menu).
- **Status:** the popup shows each channel's latest VOD, for example
  *Latest VOD: 181/181 saved (1 already deleted by Twitch) · 5 min ago*, and
  **Check now** runs a check immediately.
- **Limits:** the browser has to be running. A computer that's off or asleep
  for the whole day after a stream misses it. It always uses the *Whole VOD*
  mode, and follows your saved quality and storage limit.

---

## How it works

Twitch serves each VOD as a list of 10-second video files (an HLS playlist).
When it mutes a part, it replaces those files with copies whose audio is
silence (`123-muted.ts` instead of `123.ts`). For a while the originals stay on
Twitch's servers, and Twitch keeps **one copy per quality**, deleting them
separately.

1. **Playlist:** the extension renames every muted file back to its original
   name, so the video starts with no delay.
2. **Each muted segment**, when the player asks for it, comes from the first
   of these that works:
   1. the original file in your quality (`123.ts`, then Twitch's backup
      `123-unmuted.ts`),
   2. the sound saved on this computer,
   3. the original file in **another quality**. Its sound is spliced into the
      muted video of your quality (same timestamps, picture unchanged),
   4. the muted file, so playback never breaks.
3. **In the background**, it checks every muted part to fill the counter and
   seek bar, and (if enabled) saves the sound.
4. **Auto-save** (`src/background/`): a timer asks a Twitch tab to do steps
   2–3 for recent VODs of the chosen channels, without playing them.

It only reports on the quality you're actually watching, since each quality
can have a different amount left.

Technical notes:
- Twitch's player downloads video inside a Web Worker. The extension runs its
  hook inside that worker by wrapping `Worker` before the page loads.
- File checks use `GET` requests cancelled right after the headers, because
  `HEAD` requests fail at random on Twitch's CDN.
- Every muted segment is checked individually. Twitch deletes originals in a
  scattered way, with holes inside kept stretches and survivors inside deleted
  ones, so guessing from a few segments was measurably wrong (up to 17% of
  recoverable segments missed on one VOD). 24 segments spread over the VOD
  are checked first, only to show an early estimate; the rest follow in
  playback order, 48 requests at a time. Saving downloads 8 files at a time
  (253 segments saved in about 32 s instead of 76 s with 3).
- Files Twitch answered "not found" for are remembered per VOD (the `gone`
  store of the saved-audio database, segment numbers only, kept 90 days): a deleted
  original never comes back, so they're never checked twice.
- The audio splice works on the MPEG-TS packets directly (PAT/PMT, audio PID,
  continuity counters, timestamps). Audio is placed after the stream table so
  players recognize it from the first packet. It checks that the audio starts
  at the same time (±0.1 s) before using it. Output was verified with ffmpeg:
  the video stream is identical to Twitch's and the audio decodes with no
  errors.
- Re-encoded saves are stored as plain AAC frames and turned back into MPEG-TS
  packets (with the original timestamps) only when played.

---

## How long Twitch keeps the original audio

Twitch doesn't document it, and **it depends on the channel**. There are two
files to look for: the original, and on some VODs an "-unmuted" backup that
can last much longer.

**Originals**, measured on 81 VODs from 15 channels in November 2026:

| Time since the stream **ended** | VODs | Original audio found |
|---|---|---|
| 2–13 hours | 10 | Every VOD: usually 70–100% of the muted parts (lowest 20%) |
| 32–85 hours | 8 | None |
| 4–60 days | 63 | None |

On those VODs, the originals disappeared somewhere between 13 and 32 hours
after the stream ended. It isn't one sudden deletion: blocks disappear one after
another over those hours, and lower qualities (160p, 360p) lose theirs first.
One VOD went from fully restorable to 181/182 within a few hours, and another
was down to 25 of 204 segments ten hours after the stream. VODs are muted while the stream is still live, so a long stream
already has muted parts before it ends.

**Backups**, measured on 115 VODs from 16 channels in December 2026, 1.7 to
122 days after the stream (3 parts each). The channels were picked: 8 known to
keep the sound, 8 where an earlier check had found nothing.

| Channels | Up to 14 days | Older |
|---|---|---|
| 8 that keep it | 17 of 17 VODs | 32 of 47 VODs, the oldest 58 days |
| 8 others | none | none |

On some of those others, the sound was already gone minutes after the stream.
A channel doesn't always behave the same from one VOD to the next.

**In practice:** open a VOD soon after the stream and leave *Save audio for
later* on, or add the channel to auto-save.

---

## Other ways to get the audio back

We searched for other ways to recover audio after Twitch deletes the
originals (November 2026). In short: **there are none on Twitch's side.**

- **Every known tool uses the same files.** TwitchDownloader, twitch-dlp,
  VodRecovery and TwitchRecover all unmute by fetching the original `.ts`
  files instead of the `-muted` ones, or the `index-dvr.m3u8` playlist, which
  lists the same originals. twitch-dlp can also take the sound from another
  quality, like this extension. All of them stop working once Twitch deletes
  the files ([TwitchDownloader #1309](https://github.com/lay295/TwitchDownloader/issues/1309),
  [#210](https://github.com/lay295/TwitchDownloader/issues/210),
  [twitch-dlp](https://github.com/DmitryScaletta/twitch-dlp)).
- **The muted file has nothing left.** Its sound is replaced by digital silence
  (measured at −91 dB), not lowered.
- **If the streamer uses OBS's "Twitch VOD Track"**, music was never in the
  VOD in the first place, so even the originals are silent for it
  ([guide](https://github.com/Hyphen-ated/no-music-in-vods-tutorial)).
- **Outside Twitch:** clips made during the stream are separate files and may
  keep the sound for the moment they cover. Streamers' own YouTube uploads
  usually cut or replace the same music.

So saving the sound in time, which this extension does, is the only reliable
way. Others have built the same idea: a TwitchDownloader fork adds "saved clean
audio" playback ([pull request](https://github.com/pnsbadr/TwitchDownloader/pull/9)),
and another browser extension saves recovered parts as files
([Twitch-VOD-Unmute](https://github.com/Pouare514/Twitch-VOD-Unmute)).

---

## Privacy

- Everything happens in your browser. The extension doesn't send data
  anywhere, has no analytics and no server.
- Its only network requests go to Twitch: the same servers the player already
  uses for the VOD's video files, and Twitch's API to list a channel's VODs.
- For subscriber-only VODs, auto-save asks Twitch for access with your
  existing Twitch login, exactly as the player does. With *Channels I
  follow* on, the same login is used to read the list of channels you
  follow. The login is read in the
  Twitch page and only ever sent to Twitch. If TwitchNoSub is installed,
  auto-save runs TwitchNoSub's own code for those VODs; it only talks to
  Twitch too.
- Saved audio stays on your computer, in twitch.tv's browser storage.
- Settings are stored with your browser's extension storage (synced if you use
  browser sync).

Use it for your own viewing. The muted audio is usually copyrighted music.

---

## Troubleshooting

**Nothing is unmuted / the counter shows 0**
The VOD is probably more than a day old, and Twitch deleted the originals in
every quality. Only a copy saved earlier can help then.

**No counter next to ⚙️**
- Check that *Counter in the player* is on in the popup.
- The VOD has no muted parts: the counter only appears when there are some.
- Reload the extension (↻ in `chrome://extensions`) and then the Twitch tab.

**"Storage limit reached" in the counter's panel**
The VOD doesn't fit in your limit. Raise *Storage limit*, choose a smaller
*Saved quality*, or delete older saves in the popup.

**Auto-save shows "subscriber-only"**
The VOD needs a subscription. Log in to Twitch in this browser with a
subscribed account, or install TwitchNoSub. If it says TwitchNoSub could not
open the VOD, check that the VOD plays with TwitchNoSub on twitch.tv. If it
says TwitchNoSub's version loads its code from the web (TwitchNoSub 0.9.3 for
Chrome), load TwitchNoSub's newer code from its GitHub page instead.

**Auto-save says "Waiting for a Twitch tab to be open"**
*Open a Twitch tab if needed* is off and no Twitch tab is open. Open one, or
turn that setting on.

**Saved audio disappeared**
It's deleted along with twitch.tv's site data (clearing cookies / browsing
data, some privacy extensions or cleaners), after the *Delete saved audio
after* delay, and when the storage limit is reached. Removing the extension
doesn't delete it. Use **Back up…** in the popup to keep a copy in a file.

**Checking takes a long time**
The first visit checks every muted segment in every quality: about a minute
for 1,000 muted segments. Hover the counter: after a few seconds it already
gives an estimate. The next visit to the same VOD is nearly instant.

**On an embedded player or m.twitch.tv the counter says "N muted"**
Twitch's video servers only give the original sound of muted parts to
www.twitch.tv: from `player.twitch.tv` (VODs embedded in other websites) and
`m.twitch.tv` they refuse it. Click the counter, then **Open on twitch.tv**.
On a phone, use "Request desktop site". Saved audio is also kept per site, so
it's only available on www.twitch.tv.

**The counter says "⚠ Not active"**
Twitch shows muted parts, but the extension couldn't get into Twitch's player.
Reload the page. If it keeps happening, another extension is probably starting
the player first: click **Copy diagnostic report** and open an issue.

**Reporting a problem**
The extension's menu shows a **Status** line (self-check) and has **Copy
diagnostic report**. It copies the version, browser, settings, this VOD's
result with reasons, and the last log lines (no tokens) to paste into a
GitHub issue. **Debug logging** in the menu logs every check, splice and
save to the console (F12).

**Something looks broken after a Twitch update**
Open the console (F12) and look for messages starting with `[VOD Unmuter]`. If
the player stops loading, turn off *Restore muted audio* and reload.

**Reading the console**
Type `VOD Unmuter` in the console's filter box to see only the extension's
lines. Each says where it comes from: `page`, `player` (Twitch's video player
worker), `auto-save` or `bridge`. It also names the VOD ("squeezie 2026-11-22
· Source") and, for a muted part, its place in the video ("part 242
(40:20–40:30)"). The summary of a check is a collapsed group: with *Debug
logging* on, click it to see every part, with each file asked and Twitch's
answer (`404`, `403`: deleted; `503` or "network error": not sure, asked again
later). In Chrome, debug lines need **Verbose** ticked in the console's levels
menu. The text after each line (for example `64ca7465-…:147:71`) is the
browser's link to the code that wrote it. In the player it's a random name,
because Twitch makes its worker from a Blob. The auto-save timer logs in its
own console: Chrome: `chrome://extensions`, then *service worker* under the
extension. Firefox: `about:debugging`, *This Firefox*, then *Inspect*.

---

## Project files

The folders under `src/` say where their code runs.

```
CHANGELOG.md           What changed in each version
docs/                  RELEASE.md (release checklist), STORE_LISTING.md;
                       dev/: the dev version's plans
tools/                 build.mjs: builds dist/ for Chrome and Firefox (folders
                       + zips, and a source zip): bundles every script with
                       esbuild, then checks the page and worker bundles;
                       verify-bundles.mjs: boots the bundles in a fake page
                       and player worker (used by the build);
                       check-version.mjs (npm run check-version);
                       read-export.mjs: reads a Dev page export
test/                  Local tests (npm test; on this branch only, not on main),
                       one folder per src/ folder, and browser tests
                       (test/README.md)
manifest.json          Extension manifest (Manifest V3, Chrome + Firefox)
package.json           npm scripts (build, test, lint, format, start:*)
eslint.config.mjs      ESLint (npm run lint:code); .prettierrc.json: Prettier
web-ext-config.mjs     web-ext settings (lint, run)
.github/workflows/     CI: build and lint on every push and pull request
src/background/        The extension's background (built as background.js):
                       auto-save timer, finds recent VODs, picks a Twitch tab
src/bridge/            Content script (bridge.js): passes settings, menu and
                       auto-save requests to the page
src/hook/              hook.js, which runs in Twitch's page and, copied, in
                       the player's worker: hook-core.js (both),
                       hook-worker.js (the worker's copy), hook-page.js
  base/                shared state, logging and the names in log lines
  player/              playlist and segment requests, worker messages, the
                       SSAI swap
  recovery/            checking muted parts (which file, which quality, how
                       many requests at once), saving them, what the UI is told
  saved-audio/         the hook's side of saved audio and the deleted-files
                       cache (asks src/store-worker/)
  page-only/           never in the worker: backups, auto-save, getting the
                       hook into the player's worker, the page's side of
                       bridge.js
src/store-worker/      The storage worker: a worker each Twitch page starts
                       (on twitch.tv's origin) that owns the IndexedDB: saved
                       audio, deleted files, backups, compression to AAC
                       (aac/: WebCodecs, or WebAssembly where it can't)
src/ui/                ui.js: counter, panel, seek bar colors, hover details;
                       full-pages/: the Back up and work pages
src/pages/             The extension's own pages: menu/ (the toolbar menu),
                       welcome/ (first run), page-parts/ (used by both),
                       dev/ (the dev version's Dev page)
src/dev/               Dev version only: analysis/ (reads a log or an
                       export), collect/ (records what happens, one folder per
                       place the code runs). The release build leaves it out.
src/common/            Used by every part: settings defaults, Twitch API and
                       file names, messages, DOM helpers, number and time
                       formats, log style, saved-audio format
src/media/             MPEG-TS (find, extract, splice audio), fragmented MP4
                       (mp4-read, mp4-write, mp4-adts), ADTS, deflate
assets/icons/          Extension icons (16, 32, 48, 128 px)
assets/art/            Logo sources (SVG), 512 px logo, store images and
                       screenshots; original-*: alternative logo without
                       Twitch's shape
licenses/              Built in: licenses of the WebAssembly AAC encoder
                       (tools/build.mjs ships its worker build unchanged, from
                       node_modules, as aac-encoder.js)
```
