# Changelog

## 3.2.0 (2026-12-25)

- **New Auto-save tab.** All your channels are in one list, added by hand or
  followed, the ones that matter first, with a search and filters (live,
  problems, paused, left out). A card at the top shows what is being saved and
  how far it is, or when the next check is.
- **New Saved tab.** Search, sort and filter your saved VODs; tick several to
  pin, export, delete or make them smaller at once. When storage is nearly
  full, it says which VODs are deleted first.
- **New: undo.** Audio deleted in the menu can be brought back for 30 seconds.
- **New: save any VOD from its link**, whatever its channel, by pasting it in
  the Auto-save tab. *Try again* does the same for one that failed.
- **New: pause a channel**, or give it its own time to keep saved audio.
- **New: recent activity:** what auto-save saved, missed or failed to save.
- **New: the menu as a full page**, with details beside the lists and every
  setting explained.
- **Channel names and pictures** in both lists.
- **Fixed:** the Help tab's link to what the extension can and can't do.
- **A faster menu.** Lists redraw only what changed, so they stay where you
  were while auto-save works.

## 3.1.1 (2026-12-24)

- **New: leave channels out of auto-save.** With *Channels I follow* on, each
  channel has a ✕ button in the menu; *Left out* lists them, to take them
  again.
- **New: auto-save can download small files only.** Much less data, but sound
  that only big video files still have is missed. The default stays
  *Everything*.
- **New: delete saved audio once watched** (off by default): a day after you
  last played a VOD you watched whole. Pinned VODs are kept.
- **Bigger storage limits:** 10, 20 and 50 GB.
- **Muted sound is saved minutes sooner after a stream.** Twitch's API says
  which parts are muted before the VOD shows it, and may delete their sound
  meanwhile: auto-save no longer waits. It also looks every 30 seconds in
  the 10 minutes after the end, instead of every 2 minutes, and then checks
  only that channel.
- **Channels whose sound disappears fast are watched longer:** every 30
  seconds for 30 minutes after the stream, then every 2 minutes for 12 hours
  instead of 3.
- **Faster auto-save runs.** All channels are looked up at the same time
  (measured: 102 channels in 0.4 s instead of 2.5), and about half as many
  small files are asked for twice.
- **A clearer background tab:** a progress bar while saved audio is made
  smaller, and it says when it reads the channels you follow, or takes longer
  than usual.
- **Fewer requests to Twitch while playing.** Playing a muted part asked
  again for files the check had already ruled out: up to 5 requests for each
  part Twitch deleted. The muted file now plays at once.
- **Settings survive a reinstall.** Removing the extension deleted its
  settings, so auto-save was off afterwards without a word. A copy now stays
  with the saved audio, and the menu offers to restore it.
- **Auto-save asks again when Twitch doesn't answer.** One failed request,
  e.g. just after the computer wakes, skipped 15 channels until the next
  run. They are now asked for again after 3 seconds, then at the next
  2-minute look.
- **Older VODs are checked sooner:** 10 per run instead of 2, and a VOD about
  to pass the 7-day limit is no longer left for last.
- **A save the computer slept through is no longer cut off.** After 45
  minutes, sleep included, the next run took it for dead and closed its tab
  in the middle of saving. The tab is now asked first.
- **Firefox: no more parts that can't be made smaller.** The AAC encoder
  looped for ever on some sounds that start after near-silence. Parts left
  lossless for it are tried again the next time their VOD is made smaller.

## 3.1.0 (2026-12-18)

- **A Settings button in the counter's panel** opens the extension's menu.
- Code reorganisation, with no other change to what the extension does: folders
  by where the code runs, one name per file, repeated code written once,
  comments above every function, and a code formatter and linter. Saved
  audio, settings and backup files are untouched.

## 3.0.3 (2026-12-16)

- The same as 3.0.1, for addons.mozilla.org: 3.0.1 and 3.0.2 were only
  signed for self-distribution, and those version numbers can't be published
  there.

## 3.0.1 (2026-12-16)

- **The best quality is kept on VODs with Twitch's SSAI.** When the extension
  swapped Twitch's SSAI playlist for the direct one, it asked for that
  playlist without your login, and Twitch caps anonymous playback at 1080p:
  a 1440p "Source" disappeared from the quality menu. It now asks with your
  login, as Twitch's own player does, and without it only when that fails.
- **Auto-save catches up after the computer sleeps.** Firefox holds the
  20-minute auto-save back while the computer sleeps, so a VOD whose save
  failed (e.g. cut off by sleep) could wait hours to be tried again. The
  2-minute check now starts the overdue run soon after waking.
- **Compression no longer trips on the same part every time.** A part that
  stops the AAC encoder on two passes stays lossless instead of costing an
  encoder restart, about a minute, on every pass.
- **Fewer requests to Twitch.** When Twitch has deleted a whole kind of file
  of a VOD (one quality's originals, or its "-unmuted" backups), checks stop
  asking for it at every part and ask only now and then: about a quarter
  fewer requests, with no part found less.
- Code clean-up, with no change to what the extension does.

## 3.0.0 (2026-12-16)

- **Works with Twitch's new VOD SSAI playlists.** Twitch began rolling out
  tokenized `/v1/vod/` playlists (`vod_ssai_options`) that hide `-muted`
  segment names and made the extension show "Not active" while muted parts
  stayed muted. The extension now requests the direct VOD playlist instead
  (preserving login and subscriber access), and the diagnostic report
  distinguishes a playlist-format mismatch from an unreachable player and
  formats unlimited storage/retention settings clearly.
- **Much smaller downloads and better recovery across playback and auto-save.**
  - Fixed a reservation leak in smaller-quality trial tracking (`smallerOdds`)
    that could permanently disable fallback qualities like `720p60` after early
    hits, and stopped `smallerFirst` from treating `chunked` as smaller than
    `360p30`.
  - Auto-save now probes `audio_only` even when omitted from synthesized
    playlists (such as TwitchNoSub), and donor lookup checks
    `audio_only/-unmuted` first for both playback and auto-save while stopping
    redundant 403 probes on unavailable `audio_only` originals.
  - Prevented cold-start `chunked` downloads during checks and at the start of
    saving while smaller qualities are still being tested.
  - All-deleted non-live VODs now short-circuit after the 24-part spread sample
    even when under 36 hours old, avoiding thousands of futile 403 requests.
- **More reliable compression, auto-save scheduling, and backups.**
  - Isolated AAC WebAssembly encoder retries to the same restarted worker slot
    so a hung segment never poisons the second warm worker, and kept failed
    parts eligible for retry instead of clearing `toCompress` immediately.
  - Auto-save now dispatches urgent VOD saving before refreshing the followed
    channels list, queues `end-watch` follow-ups while a batch is active, and
    connects player workers directly to the storage worker over
    `BroadcastChannel` to avoid background-tab main-thread throttling.
  - Requests persistent browser storage directly (`navigator.storage.persist()`)
    on visible `www.twitch.tv` tabs once audio is saved, validates backup file
    headers and binary ranges before writing any records on import, and
    serializes backup export with compression.

- **Compressing no longer gets stuck.** In Firefox the encoder could stop
  without a word, and everything waited for it, up to 30 minutes per run.
  After 30 seconds of silence it's now started again and the part tried once
  more; a part that still doesn't work stays as it was saved (bigger, same
  sound) and the next one is done. It is also lighter on long VODs: each
  part written no longer re-counts every part of the VOD (1,818 parts meant
  3.3 million reads), only once at the end.
- **Auto-save leaves alone the VODs you're done with:** those whose saved audio
  you deleted (it used to save them again at the next check), and those you
  already watched whole (at least 90% really played, over one or several
  sittings). *Save it again* on a deleted VOD's page brings it back.
- **Fewer useless requests on old VODs.** Once Source has lost a muted part,
  the extension no longer looks for it in 480p and 160p: they never had it
  either (0 of 865 and 0 of 872 parts on 69 VODs). It still looks in 720p,
  1080p, 360p and audio-only, which do have some. 480p is still used to save
  with smaller downloads, and to borrow sound when you watch in another
  quality than Source. And a VOD older than 36 hours with nothing left now
  costs only its sample of 24 parts: the rest no longer starts before the
  sample's verdict (it asked about ~100 more parts in every quality).
- **"Check now" checks everything in one go.** It took only 2 VODs older than
  36 hours per click, so with many of them you had to click again and
  again. The automatic checks keep that limit.
- **After an update, auto-save no longer works in a Twitch tab that still runs
  the old version.** It uses another tab, or its own, until you reload it.
- **Auto-save says when it is making room.** Near the storage limit it
  compresses what is already saved before the next VOD, which can take
  minutes: its tab now shows how far that is.
- **The menu's "Delete all" questions fit in the menu.** The browser's own box
  was wider than the menu, so its text and OK button were cut off. The new one
  also says how many VODs and MB would be deleted.

## 2.2.0 (2026-12-12)

- **Auto-save downloads much less.** It now asks for a muted part's
  audio-only file first (its "-unmuted" backup, then its original), about
  250 KB, instead of finding the Source file (up to 8.7 MB) and often
  downloading that. Same sound. On 39 VODs less than 36 hours old, 100 of
  the 104 parts still in Source had one. A VOD without them costs a few more
  small requests. Watching a VOD also saves from that backup when it's there.
- **VODs no longer wait while others are compressed.** Auto-save now saves
  every VOD of a run first and makes them smaller afterwards; a new run can
  start meanwhile. If its tab is closed before the end, the next run that
  saves something finishes the job. When storage is nearly full, it still
  compresses as it goes, so older saves aren't deleted for nothing.
- **The most urgent VODs are saved first.** How long Twitch keeps the sound
  depends on the channel: auto-save remembers it, and starts with the
  channels that lose it fast. Among VODs older than 36 hours, the closest to
  the 7-day limit go first.
- **Faster compression in Firefox.** In its own background tab, the
  extension now compresses two muted stretches at once (one in a tab you're
  using). Parts that are already small enough, or that can't get smaller, are
  no longer read or encoded again each time a saved VOD is opened.
- **Less memory.** Downloads for saving hold about 45 MB at most together,
  instead of 8 files whatever their size, and backup files are made 40 parts
  at a time instead of a whole VOD.
- **Clearer about how long Twitch keeps the sound.** It isn't always "13 to
  32 hours": it depends on the channel, from minutes to several weeks.
- **Fixed: one dead connection could block auto-save for an hour.** A
  download that gets no answer, or no new data, for 30 seconds is now given
  up on and tried again.

## 2.1.3 (2026-12-12)

- **Fixed: parts Twitch muted later were never saved.** Twitch can mute a
  VOD in several steps, sometimes hours apart (one had 24 minutes muted when
  it was saved, and 1 h 48 in the end). Auto-save counted the VOD as done
  after the first step. It now looks again each time Twitch mutes more, also
  at VODs of the last 7 days that were already counted as done.
- **Fixed: newly muted parts could wait an hour.** Twitch's API can say parts
  are muted before the VOD's playlist shows them. A check in between found
  nothing, and the VOD waited an hour. It's now checked again 2 minutes
  later.

## 2.1.2 (2026-12-12)

- **Fixed: saving right after a stream ends didn't work with many
  channels.** Every 2 minutes, auto-save asks Twitch how much of each
  recent VOD is muted, to save it within minutes of the muting. It asked
  about up to 30 VODs in one request, and Twitch refuses more than 15, so
  with 16 or more recent VODs (easy with "Channels I follow") every request
  failed and those VODs waited for the 20-minute run, which can come after
  Twitch has deleted some originals. It now asks 15 at a time, and the log
  gives Twitch's reason when a request is refused.

## 2.1.1 (2026-12-11)

- **1.x is no longer converted.** 2.0 updated 1.x's saved audio in place,
  and no one runs 1.x anymore, so the one-time update is gone: no merge of
  1.x's separate list of deleted files, no conversion of its older record
  formats, no rewrite of its database layout, and the old "Parts I play"
  setting isn't renamed anymore. Backup files: parts in 1.x's uncompressed
  format are skipped.
- **What 1.x left in twitch.tv's storage is deleted.** twitch.tv's storage
  outlives the extension, so removing 1.x and later installing 2.x left 1.x's
  database there, no longer read. The saved-audio database moves to version
  4: a database 1.x left is emptied, its separate `vod-unmuter-gone` is
  deleted, and 2.x's unused `meta` store is dropped (2.x saves are kept). A
  Twitch tab still running an older version says to reload it instead of
  blaming a private window.
- **"Original" quality no longer reads every saved part after saving.** It
  only had 1.x's formats to repack; now there's nothing to do, so no run.
- **Clearer page in the auto-save tab.** Each VOD being saved has its own
  progress bar, with its channel and stream date (VODs often share a
  title), and the page says how many are left. VODs with nothing left to save
  are one line per channel. A partly saved VOD says so ("12 of 52 parts
  saved", and why when the storage limit stopped it) instead of looking
  complete. The counts start over when the tab is used for another run.
- **The panel's dots turn purple as parts are saved.** They only did once a
  part played from its saved copy, so a part just saved stayed green. The
  panel also updates while saving: each saved part pushed the update back,
  so fast saves could hold it until the end.
- Menu: the "Check now" button no longer wraps onto two lines.
- Menu status: one short note for subscriber-only VODs.
- Auto-save says when TwitchNoSub is too old to be used, and finds its
  patch in its page script.

## 2.1.0 (2026-12-10)

- **Firefox compresses saved audio.** Firefox's WebCodecs can decode AAC
  but not encode it, so saves stayed lossless there (1.1 to 2.4 MB per
  muted minute instead of 0.75 with *High*). Compressing now uses FFmpeg's
  AAC encoder built to WebAssembly (@mediabunny/aac-encoder, MPL-2.0;
  FFmpeg: LGPL-2.1) where WebCodecs has none. It's shipped unchanged as
  `src/aac-encoder.js` (0.9 MB, a web-accessible file for www.twitch.tv:
  the storage worker fetches it), loaded only the first time something is
  compressed, in a worker of its own that stops 30 s after. Measured in
  Firefox 161: 30 seconds of stereo compressed in about 0.5 s.
- **No more dropout at each join between compressed parts.** AAC frames
  overlap: a part's last frame also carries the start of the next one.
  Each part was encoded with silence after it, so every part following a
  compressed part started with a dropout of about 10 ms (measured: Chrome's
  encoder and FFmpeg's alike; a tick every 10 seconds in a compressed muted
  stretch). Each part is now encoded with the start of the next saved part
  behind it, and with two more frames of lead in front (FFmpeg's encoder
  takes the silence before an encode for an onset and changes its first
  windows). The worst 5 ms at a join, against the original: 0 dB before;
  now 37 to 40 dB at 96 kbps (Firefox) and 21 to 26 dB (Chrome).
- **No more dropout at the end of each compressed muted stretch.** The
  part after a stretch plays from Twitch and isn't saved, so compressing
  the stretch's last part had nothing to put after it, and that part
  started with the same ~10 ms dropout. Saving now also keeps the first 3
  AAC frames of the part after each stretch (`trail`, under 1 KB, one more
  request per stretch), as it keeps the end of the part before (`lead`).
  Measured in Firefox, the stretch's end: 0.5 dB before, 53 dB after.
  Stretches saved before this have no trail and keep the dropout.
- **The background Twitch tab no longer stays open.** Our own tab
  (twitch.tv/robots.txt) could stay open for good: a run with nothing to
  save never closed it; its close was skipped, and never tried again,
  while an auto-save was running in another Twitch tab; two requests at
  once could open two tabs (one of them forgotten); a run the tab didn't
  accept, or that never reported back, left it open; and after a browser
  restart the restored tab was forgotten (and could be used as if it were
  one of yours, never closed). Now every run closes it unless the menu
  used it in the last minute or a run is going in it (looked at again
  every minute); one tab is opened at a time; and any VOD Unmuter tab
  nothing uses (a restored one) is closed, at startup and by each run.
- **No more "errors" for subscriber-only VODs.** Auto-save can't save a
  subscriber-only VOD without access (an account subscribed to the
  channel, or TwitchNoSub), and logged it as a warning each time, which
  Chrome lists on the extension's Errors page. It's now a normal log line
  (the menu still says why the VOD isn't saved).
- **A short note for subscriber-only VODs in the menu's status.** It said
  "<channel>'s latest VOD is subscriber-only…" once per VOD, so with many
  auto-save channels the status was a wall of text, with channels repeated.
  It's now one note naming each channel once (the first 5, then "and N
  more").
- **TwitchNoSub's current code works again, and 0.9.3 is explained.**
  Auto-save found TwitchNoSub's patch through an address it left in
  twitch.tv's localStorage; its current code (November 2026) no longer
  leaves it there, so subscriber-only VODs said "install TwitchNoSub"
  although it was installed. Auto-save now reads the address where every
  version keeps it, its page script's own `patch_url`. TwitchNoSub 0.9.3
  for Chrome (its latest release) loads that patch from the web (jsDelivr),
  which auto-save won't run: it now says so, and that its newer code from
  GitHub works; the menu says so too. Checked on a subscriber-only VOD:
  TwitchNoSub's current code and its code from before saved it, 0.9.3 is
  explained.
- **Auto-save reaches VODs up to a week old.** Twitch deletes muted parts'
  originals within about a day, but sometimes keeps its "-unmuted" backups
  longer: a VOD 38 hours old still had all 756. Auto-save only looked at
  VODs that ended less than 36 hours ago; it now checks those up to 7 days
  old once, at most 2 of them per run. One with nothing left costs a sample
  of 24 parts.
- **Saving tries the smaller qualities' "-unmuted" backups.** When a part's
  original was gone and only its "-unmuted" backup was left, saving
  downloaded it from Source (~11.5 MB per 10 s at 1080p60: 8.7 GB for one
  VOD's 181 MB of sound): smaller qualities were tried only for their
  original, believed to be the only file there. Their "-unmuted" backups
  exist too (seen in 360p30), so saving now tries the same kind of file the
  check found, and counts each kind's odds apart.
- **Auto-save right after a stream ends.** Twitch mutes a VOD a few
  minutes after its stream ends (never while it's live, in every case
  measured), and deletes some muted parts' originals from minutes to hours
  later: VODs checked by the 20-minute run 1.5 hours after their end had
  lost every muted part. While an auto-save channel is live, and for 3
  hours after its stream ends, Twitch's API is now asked every 2 minutes
  how much of the VOD is muted (one small request for all of them, no
  Twitch tab), and new muting starts an auto-save run at once. Measured on
  a real VOD: muted 2–4 minutes after the end, saved 15 seconds later, all
  126 parts. (The README said Twitch mutes streams while live: it doesn't.)
- **Dev version: the mute watch.** It records what the end watch (above)
  sees: each look's muted seconds, each change with the previous look, so
  when the muting appeared is known to within 2 minutes, and what the run
  it started found (originals still there, already deleted). The Dev page
  shows it: a Mute watch tab, lines in the Log tab when a stream ends,
  muting appears and the check answers, and a "mute-watch" stage in the
  Trace tab. It goes into the export as `background/mute-watch.json`,
  `background/mute-timeline.json`, and each VOD's `vod.json`. This
  measures whether saving while live is worth building.
- **Compressing only when it can change something.** After saving, each
  VOD's saved parts were read again by a compression run, twice when
  auto-save saved it (saving's end and auto-save both asked), even with
  nothing new to compress: with the "Original" saved quality, and in a
  browser with no AAC encoder, a run can at most repack 1.x's older
  formats. A run now happens only when parts were saved since the last one
  or the saved quality changed, and a browser with no AAC encoder asks for
  no AAC.
- **Dev page: the Trace filters and the Requests tab work.** The extension
  passed only some fields on to the Twitch tab, so every Trace search
  answered with the newest lines, unfiltered (and Export… read only its
  first page of traces). The Requests tab showed the answering tab's own
  counts, usually none: the player's requests are made in its worker. It
  now counts from the dev log's request traces (every tab and worker, 7
  days), the player's own requests included, with the first and last time.
- **A separate dev version.** The build makes `dist/chrome-dev/`,
  `dist/firefox-dev/` and `…-dev.zip`: "Twitch VOD Unmuter (dev)", with the
  Dev page and its traces always on. The release builds no longer contain
  the Dev page, and loading them unpacked no longer turns it on.
- **Saving downloads much less.** Every quality of a VOD carries the same
  sound, but saving downloaded each part from the file its check found,
  usually Source (~8.7 MB per 10 s, for ~0.36 MB of sound: a real VOD took
  1,559 MB of downloads to save 80.7 MB). Saving now first tries the
  smaller qualities (audio_only, 480p30, 720p…) on a few parts, and keeps
  using one only while it has this VOD's parts at least 1 time in 4:
  Twitch deletes muted parts quality by quality, so it is learned per VOD.
  This costs at most 3 "deleted" answers per smaller quality per VOD. Once
  a smaller quality has proven itself, the check no longer hands its
  (bigger) download over to saving. The log says how many parts came from
  a smaller quality and how many MB were downloaded.
- **Auto-save runs one check at a time.** Adding several channels to the
  auto-save list in a row started a check for each at once: two could pick
  the same VOD and send it twice to the same Twitch tab, which refused the
  second (logged as "could not reach the Twitch tab"). A "Check now" during
  a run now makes one more run right after it.
- **A live stream's playlist is no longer read as a VOD's.** Watching a
  live channel put a made-up quality ("playlist") in the extension's list
  of a VOD's qualities. Harmless, but wrong.
- **Playback log: "asked" only when asked.** Playing a part whose other
  qualities were already known as deleted said "other qualities asked at
  once" although nothing was asked; it now says "already known, not asked",
  as it did for the Source files.
- **Dev version: why parts weren't saved.** When the extension is loaded as
  a temporary add-on (Firefox) or unpacked (Chrome), each finished check is
  kept in the VOD's saved record, and the menu adds a line under the VOD:
  how many parts were already deleted when first seen (no check could have
  saved them), and how many were lost between two checks (saving was too
  late) with the time between those checks. Hover the line for every check.
  Store installs record and show nothing. History starts with this version,
  so a VOD saved earlier counts its old losses as "already deleted when first
  seen" at its first recorded check.
- **Dev version: a Dev page and logs that survive.** In the dev version
  only, the menu's Help tab opens a Dev page with:
  - **the persistent log**: every line of the background, the page, the
    player and auto-save, kept for 7 days (40,000 lines at most) in storage
    of its own, so reloads, closed auto-save tabs and the computer sleeping no
    longer lose it; debug lines are kept even with "Debug logging" off.
    Filters by words, level and source; "Copy shown" for a bug report;
  - **auto-save runs**: every run, browser start and install, with the gaps
    when nothing ran (computer asleep or off, browser closed) shown in
    orange; routine runs fold into one row;
  - **VODs**: each saved VOD's check history, with parts deleted before any
    check apart from parts lost between checks, and how long after the
    stream each check ran;
  - **requests**: every request the extension made to Twitch for each VOD,
    per kind (check, save, lead, play) and answer (200, 403, 503…), with
    the MB downloaded; also logged after each check and save.
  - **Export…** saves all of it as a JSON file.
- **Dev version: a technical trace of every step.** The Dev page's Trace
  tab records, for developers, what the extension does and why, filterable
  by VOD, part number, stage and words (click a part to follow it through
  every stage):
  - **playlists**: the master playlist's variants (bandwidth, resolution,
    codecs, MP4 or TS), each quality playlist (files, target duration, end
    tag, muted parts, how they are rewritten) and Twitch re-muting parts;
  - **checks**: the plan (sample, order, workers, quality orders), each
    part's files asked with their answers and timings, the verdict, the
    sample's "old VOD" decision, retries and the summary;
  - **requests**: every request to Twitch (URL without its query, status,
    readable headers, time, attempt, whether saving took the body) and the
    rate limiter (429/503, Retry-After, requests at a time);
  - **playback**: for each part the player asks for, every step (same
    quality, saved copy, other qualities), the donor's demuxing (MPEG-TS
    PMT and audio PIDs, stream type, PTS, AAC frames, sample rate; MP4
    tracks, AudioSpecificConfig, timescale) and the splice (packets
    replaced, continuity counter shift, PTS gap, output size), or exactly
    why it failed;
  - **saving**: each download, the AAC frames, how they are packed and
    stored, the lead frames for seamless joins, hand-offs from the check;
    **compression** results; **auto-save** (which VODs were picked and
    why, the access token, playlists, timings of each step).
  URL queries (tokens) are never kept, nor the IP address, serving id and
  country Twitch puts in the master playlist (only an allowlist of its
  session data is kept; qualities Twitch withheld are decoded). Exports
  also blank them in traces kept before this fix.
- **Dev version: the export is a ZIP of files, a folder per VOD.** The Dev
  page's Export… now saves a ZIP: `vods/<channel>_<day>_<id>/` holds that
  VOD's saved totals and check history (`vod.json`) and one file per trace
  stage (`playlist.json`, `check.json`, `request.json`, `play.json`,
  `save.json`…); `background/` has the background's log, auto-save runs
  and traces; `page/` the Twitch tab's log and request counts; `other/`
  the traces about no VOD in particular (rate limiting). Every trace kept
  is included (read a page at a time); each JSON file has one entry per
  line, and a README says what is where.

## 2.0.1 (2026-12-07)

- **Saving asks Twitch far less.** Each muted part is now downloaded from the
  file its check already found, instead of first asking audio_only, 480p30 and
  720p60 (and their "-unmuted" copies), which are usually deleted for muted
  parts. A 400-part VOD went from about 2,000 failed requests to about none.
  The other qualities are still tried if that file is gone since.
- **Saving no longer gives up when Twitch is busy.** A "too busy" answer
  (429/503) while saving made it move on to the next quality, which is
  usually deleted for muted parts, so on a busy day parts weren't saved at
  all, after a pause at each of the 12 files. The same file is now asked
  again after the pause. The same went for the few KB fetched before each
  muted stretch for seamless joins: it is no longer dropped after one busy
  answer.
- **Parts are downloaded once, not twice, when saving has room.** The check
  asks Twitch for each muted part's file and used to cancel the download as
  soon as Twitch answered. When saving will want that part and a save slot is
  free (or one round away), the check now hands the download over to saving
  instead, and saving doesn't ask for it again. The log says how many parts
  were saved this way ("saved N part(s) while checking").

## 2.0.0 (2026-12-02)

Auto-save:
- **Channels I follow** (off by default): auto-saves every channel you follow
  on Twitch, read with your Twitch login every 6 to 24 hours. The menu shows how
  many you follow and which ones had a recent VOD.
- **The background Twitch tab explains itself.** When no Twitch tab is open,
  auto-save opens twitch.tv/robots.txt in the background, as before; that tab
  now shows a VOD Unmuter page instead of Twitch's robots.txt text: what it's
  saving, progress, what was saved, why the tab is open, and that it closes
  by itself.
- Deleting saved audio in the menu no longer leaves auto-save thinking those
  VODs are done: the next check saves them again, while Twitch still has
  their sound.
- **Fewer rechecks, and the background tab opens less often.** Auto-save
  now asks Twitch's API how much of each VOD is muted (in the same request
  that lists the channel's VODs), so the Twitch tab opens only when there is
  something new to save: not for VODs with nothing muted (done 12 hours after
  the stream), nor for live streams with no new muted part. VODs whose muted
  parts are all saved (also while watching) aren't checked again, and stay
  known as done when a channel leaves the list. The followed list is re-read
  when a Twitch tab is open anyway; a tab is opened just for it only after
  24 hours.
- **Saves 2 VODs at a time**, so a long list finishes about twice as fast.
  The background tab shows both.
- **Gentler in a tab you're using.** When auto-save runs in one of your
  Twitch tabs (not the extension's own), it saves one VOD at a time with
  fewer requests at once, leaving room for the stream you're watching.
- **Backs off when Twitch is busy.** When Twitch answers "too many requests"
  (429) or "overloaded" (503), checks and saves send fewer requests at once,
  wait as long as Twitch asks, and go back to full speed once it's calm.

Menu:
- **The Saved tab works without a Twitch tab**, and stays editable: it shows
  the extension's copy of the saved list (details only, no audio), kept up to
  date by Twitch pages ("Updated 5 min ago"). Deleting, pinning or
  compressing opens the background Twitch tab for a moment if none is open.
- **Firefox: asks for access to twitch.tv when it's missing.** Firefox can
  leave a Manifest V3 extension without access to its sites. Nothing worked
  then. The menu and the welcome page now show an **Allow** button.
- The diagnostic report counts followed channels too.

Saved audio:
- **Compression no longer runs in Twitch's video player.** Saved audio is
  re-encoded to AAC in a separate worker, so it never competes with playback.
- **Upgraded in place.** Saves stay in twitch.tv's storage, as in 1.x (so they
  survive removing the extension); 1.x's older formats are converted to the
  current one (same sound, smaller).

Fixes:
- **An ad during a VOD hid the counter and seek bar colors.** Twitch's ad
  playlists have no muted part, and were taken for a VOD without any.
- **Memory on long sessions.** VODs played in several qualities were never
  freed (the qualities not playing stayed "unfinished"); notes about VODs
  with nothing muted are capped too.
- **Less work on twitch.tv.** Only Blobs that can hold a worker's code are
  read (not images or video), and only Twitch's player worker is wrapped:
  other workers keep their own address.
- **Marathon VODs**: past 26.5 hours (the MPEG-TS clock wraps), borrowed
  sound was refused as "not the same part".
- **The "…" badge stayed for up to 45 minutes** when the tab running an
  auto-save was closed.
- **Settings from a backup file** are checked (known settings, values the
  menu offers), and "Also restore settings" starts off: a file from someone
  else can't shorten how long your saves are kept.
- **TwitchNoSub compatibility** loads only TwitchNoSub's own patch file.
- Smaller: the seek bar no longer redraws on every player change for a VOD
  it can't color; a stray byte pattern no longer drops the rest of a part's
  sound when compressing; the first part of a VOD no longer asks for a
  part "-1"; a pasted VOD link no longer adds a channel called "videos";
  WebCodecs audio buffers are released right away.

- **Lighter on twitch.tv.** The extension runs only in the main Twitch page
  and in Twitch's embedded player, not in every frame inside Twitch (chat,
  Twitch extensions). The embedded player and the mobile site start no
  storage worker (they never save). On live streams and non-VOD pages the
  in-player UI goes idle. The counter's details panel is no longer rebuilt
  while it's closed.
- **Several Twitch tabs together stay under the storage limit.** Making room
  and saving are one step that tabs take in turn, and only one tab
  compresses at a time.

Under the hood:
- **Real modules, built with esbuild.** The hook, the in-player UI and the
  extension scripts are now bundled by esbuild from ES modules, replacing the
  hand-written "@include" assembler in build.mjs.
- **Shared code instead of copies.** Settings defaults, Twitch API calls, DOM
  helpers and the AAC support check each live in one module.
- **One saved-audio database**, with each VOD's totals added up from its parts
  instead of kept as counters.
- **One message protocol.** Every message between the extension's parts
  (popup, background, bridge, page, player, UI) is listed in
  `src/common/protocol.js`, with named constants, so a typo fails the build.

## 1.7.0

Auto-save:
- **Subscriber-only VODs with TwitchNoSub.** When TwitchNoSub is installed,
  auto-save opens subscriber-only VODs through it (loading TwitchNoSub's own
  playlist patch in a small worker) and saves their muted parts like any
  other VOD. Without it, the error now mentions TwitchNoSub as an option.

In the player:
- **Saved parts aren't re-checked.** Parts already saved on this computer
  count as unmuted right away, without asking Twitch about them (playback
  still tries Twitch's original first). A VOD saved in full opens with its
  final counter instead of a check of every part, and the panel no longer
  shows more saved than unmuted (e.g. "256 / 44"). Parts whose saved copy is
  deleted (from the menu, or behind you in *Parts ahead of me*) are checked
  with Twitch again.

## 1.6.0

In the player:
- **Mixed MP4 ↔ MPEG-TS recovery on Enhanced Broadcasting VODs.** High qualities
  streamed as fragmented MP4 (`1440p60` / `chunked` HEVC/AV1) can now borrow
  sound from `.ts` qualities (`audio_only`, `720p60`, `480p30`) and save directly
  from `audio_only/*.ts` (~40× smaller downloads than full `.mp4` video
  segments), and `.ts` qualities can borrow sound from `.mp4` qualities. Each
  donor quality's container is detected with at most one cached `init-0.mp4`
  check per VOD (`0` extra requests on pure `.ts` VODs).
- **Playhead-priority checking on long VODs.** After the initial 24-segment
  spread sample, segments at and ahead of your current playback position are
  checked first (wrapping around to `0:00` afterward), so seeking deep into a
  long VOD resolves the seek bar around you right away.
- **Live seek-bar hover details & smart auto-skip while checking.** Hovering
  green, red or grey parts of the seek bar now shows details while the VOD is
  still being checked, and *Skip parts that stay muted* skips confirmed deleted
  stretches without waiting for the whole VOD check to finish (holding briefly
  if an adjacent part is still pending so contiguous stretches skip in one jump).
- **Skip-muted notification with *Undo*.** When *Skip parts that stay muted*
  jumps forward, a brief pill (`Skipped 40:20 – 42:10 (still muted) · Undo`)
  explains why playback jumped and lets you jump back in one click.
- **Pin, *Save this VOD*, active-part highlight and `‹ Prev` / `Next ›` in the
  panel.** Pin a VOD (`📌`), trigger a one-off full save even when global saving
  is off or set to *"Parts ahead of me"*, see the currently playing muted range
  highlighted in the list, and step between muted stretches. Panel height adapts
  to short split-screen players, and Theatre / Fullscreen control rebuilds
  re-mount the counter and seek bar immediately via `MutationObserver`.

Saved audio, backups and auto-save:
- **Backups keep `📌` pins and can include settings & auto-save channels.**
  Importing a `.vodunmuter` file now preserves pinned VODs so automatic cleanup
  never removes them, and backups can optionally export and restore your
  settings and auto-save channel list.
- **Clean up VODs Twitch already deleted.** The *Saved* tab checks saved VOD IDs
  in batches, marks VODs that no longer exist on Twitch (`deleted on Twitch`),
  and offers a one-click **Clean up** button for unpinned deleted VODs.
- **Storage bar breakdown, search filter & offline compression.** The storage
  bar distinguishes pinned vs. evictable space and warns when the browser's
  origin quota is lower than your limit; a live filter appears when 6+ VODs are
  saved; and **Compress lossless saves** on the backup page (or lowering *Saved
  quality* in the menu) re-encodes older lossless saves offline with zero
  network requests. WebCodecs AAC compression also falls back to raw
  `mp4a.40.2` output wrapped in ADTS headers when native ADTS output isn't
  supported.
- **Faster, more resilient auto-save.** Channel checks are batched into
  15-channel GraphQL queries instead of one request per channel, you can paste
  multiple channel names or links at once, auto-save checks `/vod/v2/` with
  HEVC/AV1 codecs enabled, and *Check now* pings open Twitch tabs to clear stale
  locks if an earlier tab closed or hung.

Behind the scenes:
- **Bounded memory, SPA VOD-switch fixes & hot-path optimizations.** Idle VOD
  maps (`playlists`, `known`, `mp4Inits`, `renditions`, `segments`) are evicted
  on SPA navigation and after auto-save runs; instant `0.0 s` cached checks on
  SPA VOD switches are no longer cleared by the next UI tick (fixing false
  `"Not active"` / `"unreachable"` warnings); master-playlist qualities are
  shared across multiple player workers; cancelled pre-roll ad playlists
  (`AbortError`) no longer log playlist errors; segment lookups use `O(1)`
  `job.byNum`; watched-part deletions batch into a single IndexedDB transaction;
  MP4 `moof` fragments write in one pass; MPEG-TS header parsing enforces strict
  188-byte packet bounds; and worker injection decodes binary `Uint8Array`
  `Blob`s without sync XHR and supports `{ type: 'module' }` workers.
- **Zero-dead-code build gate.** `node build.mjs` now fails on unused
  imports, unreferenced top-level declarations, or unneeded module exports
  across `src/` and `popup/`.

## 1.5.0
### 1.5.0 adds clickable muted segments, automatic skipping of unrecoverable muted audio, improved UI and accessibility, fixes VOD detection, and restores original audio in fragmented MP4 streams (HEVC/AV1), with enhanced diagnostics.
In the player:
- **Click any muted part in the panel to jump to it.** Each line under *Muted
  parts of this VOD* (`40:20 – 40:30`) now seeks the video to that moment
  (also works with the keyboard: `Tab`, then `Enter` or `Space`).
- **Fix: the checking spinner (`⟳ 29%`) reset every 250 ms.** Each progress
  update rebuilt the counter button and restarted the 800 ms spin animation at
  the top (~112° per tick), so it twitched on the right side instead of
  spinning. The button and its spinner now stay mounted in the DOM while the
  percentage and panel update in place.
- **Fix: panel and counter alignment.** The open panel no longer overlaps the
  seek bar above the control row; values in the top stats table (*Source*,
  *279*, *0*, *46m 41s / 46m 41s*) align flush right with the muted parts list
  below; the speaker icon is vertically centered with the counter digits;
  *Delete saved audio* and *Export to a file* align to the left and right
  edges; and reopening an already-saved VOD shows its saved size (`· XX MB`).
- **Skip parts that stay muted** (off by default, under *In the player* in the
  menu). When a VOD has muted stretches whose sound Twitch already deleted,
  the player jumps straight past them (`r.start` → `r.end`). Parts still being
  checked or waiting for a network retry are not skipped, and clicking a muted
  part in the panel lets you watch it without being jumped away.
- **Keyboard and screen-reader access:** the counter button sets
  `aria-expanded`, pressing `Escape` closes the open panel and returns focus
  to the button, and the panel's list is reachable with `Tab`.
- **Fix: VOD id not read from Twitch's new playlist address.** Twitch's
  player now asks for `usher.ttvnw.net/vod/v2/<id>.m3u8`; the id is read from
  both forms again, so saves get their title and link without waiting for
  the page.
- **MP4 VODs (HEVC/AV1) are unmuted when the original is still there.**
  Twitch now serves some VODs as fragmented MP4 (`init-0.mp4`, `123.mp4`,
  `123-muted.mp4`) instead of MPEG-TS; the extension ignored them, and the
  panel said it couldn't reach the player. Their muted parts now play the
  original (`123.mp4`, then `123-unmuted.mp4`) of the quality being watched,
  else the sound of another quality spliced into the muted file
  (`src/media/fragmented-mp4.js`: the AAC samples are swapped and the
  moof/mdat pairs rewritten; the AAC settings must match and the sound must
  start and end within 0.1 s). Their sound is saved too (while watching and
  by auto-save), in the same format as MPEG-TS VODs: the AAC frames get an
  ADTS header and a 90 kHz start time, so compression, backups and the
  storage limit work unchanged; when played, a saved copy is turned back
  into MP4 samples on the watched quality's clock and spliced in.
- **Diagnostics:** the report now says when a VOD's playlist had no muted
  parts in it (with two example file names), and with debug logging on, when
  a playlist request was refused (e.g. `403` for a sub-only VOD) and which
  qualities the master playlist listed.

Saved audio, backups and auto-save:
- **VOD title and direct link in the saved list.** Saved VODs now remember
  their Twitch VOD id and stream title (both when watched and when
  auto-saved), so the *Saved* tab shows the stream title and a `↗` link to
  open the VOD on Twitch (even when two streams happened on the same day).
- **Smaller lossless saves (especially in Firefox).** Lossless saves (`fmt:
  'adts'`) now strip the 188-byte MPEG-TS packet headers, PES headers and
  `0xff` adaptation-field stuffing before compressing with deflate, then put
  the MPEG-TS packets back when played. The AAC frames are bit-for-bit
  identical, and lossless saves (Firefox, or *Original* quality) are about
  10–15% smaller. Older lossless saves are upgraded automatically when the VOD
  is opened.
- **No duplicate downloads in *"Parts ahead of me"* mode.** When the player
  downloads a muted part ahead of your position before the background saver
  gets to it, that download is now saved directly instead of being fetched a
  second time.
- **Backup page:** **Select all** and **Select none** buttons when exporting
  several VODs, stream titles in the list, automatic refresh of the menu's
  offline saved-VOD cache after importing, and a clear message (keeping what
  already fit) if browser storage fills up during an import.
- **Auto-save:** adding a channel or clicking *Check now* while an auto-save
  run is already going now queues a follow-up check right after it finishes,
  reusing the background tab instead of waiting for the next 20-minute timer.

Behind the scenes:
- **`src/ui.js` (958 lines) is split into 7 modules** under `src/ui/`
  (`dom.js`, `state.js`, `backup-page.js`, `diagnostics.js`,
  `explanations.js`, `panel.js`, `seekbar.js`), put together and checked by
  `node build.mjs` (imports, duplicate declarations, cross-module assignments,
  and a fake-page sandbox check) the same way `src/hook.js` is.
- **Shared channel input helper** (`popup/channel-form.js`) used by both the
  menu and the first-run welcome page.

## 1.4.0

### Clearer logs, two fixes, and the code reorganized underneath (nothing else
changes in what the extension does).

**Clearer logs** (console, F12). Every line has a purple `[VOD Unmuter]`
badge, says where it comes from (`page`, `player`, `auto-save`, `bridge`,
`background`), names the VOD by channel, stream day and quality ("squeezie
2026-11-22 · Source"), and a muted part by its place in the video ("part 242
(40:20–40:30)"). Type `VOD Unmuter` in the console's filter box to see only
these lines.
- **The end of a check** is one line: how many muted parts can be unmuted and
  from where, the muted time, the stretches that stay muted ("53:04–54:25 (8
  parts), …") and how long it took. With *Debug logging*, click it to open
  every part, in VOD order. Neighbours with the same result share a line, and
  each file asked shows Twitch's answer (`200` found, `403`/`404` deleted,
  `503` or "network error": asked again later, "remembered": no request
  needed). It also says when the time went to waiting for a free request slot
  rather than to Twitch.
- **New lines:** when checking starts. Each muted part the player plays, and
  how (*Debug logging*). What was saved, from which quality, how many MB, and
  why any part wasn't. What compression freed. Retries and their result.
  Settings changes, deletions, and backup files made and read.
- **Auto-save** logs each run in the background's own console (Chrome:
  `chrome://extensions`, "service worker"; Firefox: `about:debugging`,
  Inspect). It shows each channel's recent VODs and why each one is or isn't
  saved now ("tried 0.2 h ago, again after 15 min"), which tab is used, and
  the result per VOD.
- **Warnings** say which VOD and part they are about, and errors can be
  expanded to see where they happened.

Fix: **the menu's saved list said "258 parts" instead of "258 / 1174
parts"** (and didn't say why the rest wasn't saved) when nothing had been
saved yet by the time the VOD's check ended, e.g. a VOD whose first muted part
is far from where you start watching. The totals are now added as soon as the
first part is saved.

Fix: **with the browser's storage full, the console got a warning every
second** while watching (the extension couldn't save how far you got).
"Storage is full" is now said once, as for saving.

**Firefox 140 or newer** is now needed (Firefox for Android: 142), up from
128: the add-on's "collects no data" declaration, which addons.mozilla.org
asks for, only exists from those versions. Firefox 128 ESR is no longer
supported by Mozilla.

Behind the scenes:
- **`src/hook.js` (2,100 lines) is split into 20 modules** by what they do:
  `shared` (constants, state, logging), `media` (MPEG-TS, ADTS,
  compression), `storage` (IndexedDB, deleted-files cache, backups),
  `recovery` (checking, what the UI is told, saving, auto-save), `player`
  (playlists, segments, messages, getting into the player's worker),
  `messaging` (the page's side of `bridge.js`). `node build.mjs` still needs
  no dependencies. It puts them back into one plain `src/hook.js` (nothing
  minified or renamed, a banner before each module) and checks the result:
  every module imports what it uses, nothing is declared twice, nothing a
  module imports is changed elsewhere, the player's copy uses no page-only
  code, and the built file runs in a fake page and a fake player worker that
  have nothing else in them.
- **Less code in Twitch's player:** its copy of the hook leaves out what only
  the page uses (backup files, auto-save): 84 KB instead of 91 KB.
- `README.md`: the new layout, reading the console.
  `STORE_LISTING.md`: the reviewer notes explain the build.
- **Repo setup:** a root `package.json` with npm scripts (`build`, `lint`,
  `start:firefox`, `start:chrome`) using Mozilla's `web-ext`, a
  GitHub Actions check that builds and lints every push and pull request,
  `.editorconfig`, `.nvmrc`, LF line endings, and a wider `.gitignore`.

## 1.3.0

**"Parts ahead of me"** replaces "Parts I play" in *What to save*. Only the
muted parts ahead of where you are are kept: once you've played 20 s at a
position, the saved copies of every part before it (watched or skipped, e.g.
when you jump to where you stopped yesterday) are removed, and a part you
watch through is removed too. The furthest position is remembered per VOD.
Parts behind the player's position are never downloaded in the first place:
saving waits for the position (up to 15 s), then goes forward from it, nearest
first, and rewinding saves the parts that are ahead again. Tested: opening a
VOD 60 s before its last muted stretch saved only the 4 parts ahead (of 108). "Watched" follows the video's real
position (not what the player buffers ahead, not ads). Tested: 48 s watched
inside a muted stretch → 4 copies removed (94 → 90). A setting of "Parts I
play" switches to it. Hovering a part of the seek bar now also says whether
it has a **saved copy** ("yes", "14 of 18 segments, 4 removed after you
watched them", "none", …).

Fix: **auto-save errors stayed after removing the channel** (e.g. "1 problem:
subscriber-only" forever). Removing a channel now forgets its VODs and
errors. A subscriber-only VOD without a subscription is no longer a
"problem" (red status, "!" on the icon): it's a note, and the channel's line
says "needs a subscription to save". It's retried every 3 hours instead of
every 15 minutes.

Redesigned menu: four tabs instead of one long page.
- **Settings:** the player, then saving.
- **Auto-save:** channels and options.
- **Saved:** a storage bar, then one collapsible group per channel, one line
  per VOD.
- **Help:** status, diagnostic report, debug logging, links.

Texts are shorter (details on hover), the header has a status dot (green or
red), and dropdowns no longer stretch the labels into several lines. The
menu remembers the last tab.

Phase 4:

- `RELEASE.md`: release checklist.

Phase 3, features:

- **Live checking.** The seek bar fills in while VOD parts are checked (grey =
  not checked yet), and the counter opens its panel during the check, with
  what is known so far.
- **Saved audio list, in the menu:**
  - grouped by channel, with a total and **Delete channel**;
  - each VOD says how much is saved and why the rest isn't, e.g.
    "94 / 108 parts saved · 14 deleted by Twitch before saving";
  - **📌 Pin** a VOD so neither "Delete saved audio after" nor the storage
    limit ever removes it;
  - **⤓ Export** one VOD (also from the player's panel: "Export to a file");
  - the list shows even with no Twitch tab open (read-only, with its date).
- **Auto-save:**
  - suggests channels whose VODs you saved ("+ zackrawrr");
  - optional **Notifications** when it saves a VOD or can't;
  - the toolbar icon shows "…" while it runs and "!" when something needs
    attention.
- **Firefox:** the saved quality switches to Original by itself. High and
  Small can't be made there (no AAC encoder), so they're disabled in the menu.
- Not done: **auto-save your follows**. Twitch refuses to list follows to
  extensions, even logged in ("service error" without its internal signed
  requests), and reading them from the page would break with every redesign.
  The suggestions above are the substitute.

Fix: **counter showing another tab's VOD** (e.g. 416/420 then 496/496 after
changing a setting). The extension's parts talk over a channel that every
twitch.tv tab shares, so a tab could show the result of a VOD open in another
tab, and every setting change made all tabs answer at once. Every message now
says which tab it comes from, and the counter only listens to its own tab.
Tested with two tabs on different VODs: the previous build showed the other
tab's 0 / 205 instead of 94 / 108; the fixed one never does.

Also more robust:
- If another extension starts a second player worker in the same tab, the
  counter follows the copy that really downloads the video.
- If Twitch changes which parts of a VOD are muted while you watch, parts it
  no longer mutes leave the count (tested: 30 parts unmuted, 94 / 108 →
  64 / 78).
- Seek bar parts with an invalid position are skipped instead of producing
  "NaN%" warnings, and the cause is logged once.

Phase 2, explanations and reliability:

- **Why each part is still muted.** Hover a red part of the seek bar:
  - "deleted in every quality (checked: Source, 720p60…)";
  - "not checked one by one (old VOD)";
  - "network problem, checked again automatically" (shown in yellow);
  - "sound found but its timing didn't match";
  - "saved copy unusable".

  The panel's list shows a short version for each part.
- **Why the whole VOD isn't unmuted.** The panel starts with a verdict, e.g.
  "Twitch deleted the original sound of 205 parts: the stream ended 12 days
  ago, and Twitch deletes it 13 to 32 hours after a stream". It comes with a
  **Why?** link and an **Auto-save <channel>'s next VODs** button.
- **"Not active" warning.** When Twitch shows muted parts but the extension
  never heard from the player (usually another extension started it first),
  the counter says **⚠ Not active**. Its panel has a reload button, a
  diagnostic report button and a link to open an issue. It waits 8 s to avoid
  false alarms (tested on 3 VODs, including a late mature-content gate).
- **Diagnostic report.** **Copy diagnostic report** in the panel and the menu
  copies a text for a GitHub issue:
  - version, browser, settings;
  - the VOD's result with reasons;
  - each part of the extension's state;
  - self-check;
  - the last log lines.

  No tokens, URLs shortened.
- **Status in the menu.** "Status: OK" or the list of problems:
  - restoring turned off;
  - storage blocked or full;
  - player not reached;
  - auto-save errors.
- **Console.** One logger with levels, lines prefixed
  `[VOD Unmuter] · player:` / `· page:` / `· auto-save:`, and errors that
  used to be silent are now logged. A **Debug logging** switch in the menu
  shows every check, splice and save.
- **First-run page** after installing. It explains the 13–32 hour limit, lets
  you add auto-save channels, and covers what doesn't work (embedded players,
  mobile site) and the Firefox storage note.
- **Seek bar:** inside green (and red) parts, the part you've already watched
  is drawn light, almost white, so you can see where you are. Twitch's
  position marker stays on top.

Phase 1, bug fixes:

- **Counter flickering to another result when changing a setting** (e.g.
  416/420 then 496/496). When another extension (such as TwitchNoSub) fetches
  a VOD's playlist from the page, the extension's page copy checked that VOD a
  second time and answered too. Only the copy that really plays the VOD
  reports now, and the page copy no longer checks twice.

- **Network errors no longer count as "deleted".** A timeout or server error
  used to make a part look deleted for good, and a part *played* during an
  outage stayed muted for the whole session. Now only "not found" answers
  mean deleted. Others are shown as "not checked yet (network problem,
  retrying)" and checked again after 30 s, 2 min and 5 min. Tested with
  Twitch's servers failing for 15 s: back to 94 / 108, the same as without
  errors.
- **Only the quality being played is checked.** The player loads several
  qualities when it adapts, and each one used to get its own full check (up
  to 5× the requests, and the counter jumped back when the quality changed).
  Other qualities now wait, and resume if the player switches to them.
- **Embedded player and mobile site.** Twitch's video servers refuse the
  original files of muted parts to `player.twitch.tv` and `m.twitch.tv`
  (same file: 200 from www.twitch.tv, 403 from those). The extension used to
  report every part as deleted there, and remember it. Now it shows "N muted"
  with an explanation and an **Open on twitch.tv** button (same moment).
- **Firefox can't compress saved audio.** It has no AAC encoder, so *High*
  and *Small* silently stayed lossless (2–3× bigger). The popup and the
  counter's panel now say so.
- **Browser storage full.** Saving now stops once with a clear message in the
  panel, instead of failing on every segment.
- **No more synchronous request when the player starts** (Firefox showed a
  warning for it). It's still used as a fallback when another extension
  creates the player.
- Console: one summary per VOD, with how many parts are deleted, not checked
  (old VOD) or not checked yet (network problem).

## 1.2.0

Faster:

- **Old VODs are checked in seconds.** When a stream ended more than 36 hours
  ago and none of the 24 sample segments still has its sound, the rest isn't
  checked one by one (none of the 71 VODs we measured that old had any
  original left). 205 muted segments: 24.5 s → 7.9 s. The counter's panel
  says why, and any part you play is still checked.
- **Checking is faster:** 48 requests at a time instead of 24 (270 muted
  segments: 14 s → 10 s).
- **Saving is more than twice as fast:** 8 downloads at a time instead of 3
  (253 segments: 76 s → 32 s). This matters because Twitch deletes the
  originals within a day.

Bug fixes:

- **Wrong counter after changing VOD.** Twitch changes pages without
  reloading. Going from a VOD with muted parts to one without kept showing the
  previous VOD's counter and progress. It now disappears.
- **VODs still recording stopped growing.** While the stream was live, the
  extension kept serving the first copy of the VOD's playlist, so the player
  never saw newer parts and new muted parts were never unmuted or saved. The
  playlist is now refreshed, and new muted parts are checked and saved.
- **Missing files of a live VOD were remembered for good.** The newest files
  of a stream can take a moment to appear in every quality, so "not found"
  is only remembered once the VOD has ended.
- **Auto-save gave up too early on VODs with nothing muted.** It now keeps
  checking them for 12 hours after the stream, in case Twitch mutes parts
  later.

## 1.1.0

- **Faster on long VODs.** Checking runs 24 requests at a time instead of 12
  and goes in playback order. On a VOD with 1,026 muted segments, all
  deleted: 144 s → about 70–85 s.
- **Progress that moves.** The counter's percentage now counts each segment,
  instead of staying at 0% until whole stretches were done.
- **Early verdict.** 24 segments spread over the VOD are checked first. After
  a few seconds the counter turns red (🔇) if none of them can be unmuted, and
  its hover text gives an estimate. It also says when the stream ended more
  than 32 hours ago.
- **Deleted files are remembered.** Opening a VOD again skips files Twitch
  already deleted: 85 s → 2 s on the same VOD.
- **Back up saved audio.** *Back up…* in the popup exports saved VODs to a
  `.vodunmuter` file and imports them again, in the same or another browser.
- Fix: the extension now gets into Twitch's player even when another extension
  (e.g. one that also wraps the player) starts it first.

## 1.0.0

First release.
