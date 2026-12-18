# Plan: a much better Dev page

**Built** on 2026-12-12, all 18 changes. All of it stays on `dev-debugging`: no
dev feature goes to `main` or into a release (`build.mjs` fails if a release
contains any of it).

**Goal.** Open the page and see what went wrong, without reading thousands of
rows. The last analysis of a dev log needed scripts written by hand: the page
had the data, but not the answers.

**How this was measured.** The current page was run in Chrome with the export
of 2026-12-12 (62,676 traces, 1,370 log lines, 69 VODs traced, 3 days). Real
use is slower: here the data skipped the background and the Twitch tab.

| # | Change | What you get | Size |
|---|---|---|---|
| 1 | Indexed log | Searches in milliseconds, not over a second | Medium |
| 2 | Honest signals | Red means a problem, "403" finds 403s | Small |
| 3 | Overview tab | The problems found, listed first | Medium |
| 4 | One page per VOD | A VOD's whole story in one place | Large |
| 5 | Real auto-save runs | How long a run took, and on what | Medium |
| 6 | Record what 2.2.0 added | Its improvements can be checked | Small |
| 7 | Open an export | Read and compare logs without scripts | Medium |
| 8 | Live view | Watch a run as it happens | Medium |
| 9 | Richer exports | Everything, with spreadsheets and the problems found | Medium |
| 10 | Catch crashes | The extension's own errors get recorded | Small |
| 11 | Action buttons | Re-check, save or compress a VOD on demand | Medium |
| 12 | Failure switches | Try "Twitch is busy" or "storage full" at will | Medium |
| 13 | Listen and check the sound | Hear a saved part, find gaps at the joins | Large |
| 14 | Channels tab | How long Twitch keeps each channel's sound | Small |
| 15 | Benchmark button | One encoder or two, measured in your browser | Small |
| 16 | Storage tab | What is stored, and whether it is healthy | Medium |
| 17 | Make a test from a VOD | A real problem becomes a repeatable test | Medium |
| 18 | Problem alerts | The icon tells you when something breaks | Small |

## Build order

1. **Base:** 1, 2, 10, 6. Fast searches and complete, honest data. The rest
   reads it.
2. **Answers:** 3, 4, 5, 14. The new page: Overview, VODs, Runs, Channels.
3. **Tools:** 11, 15, 12, 16. Things to do, not only to read.
4. **Sharing:** 9, 7, 17. Exports, comparisons, tests.
5. **Last:** 8, 18, 13. Live view, alerts, sound checks.

Each round leaves a page that works, so it can stop after any of them. After
round 2 the tabs are: Overview, VODs, Runs, Channels, Log, Trace. Round 3 adds
Tools and Storage.

## 1. Indexed log

**Problem.** The log has no index, so every search reads all of it. Opening the
page reads it twice: once for the log lines, once to count requests.

**Evidence.**

- Opening: 1.8 s. Any search by VOD, part or word: 1.2 to 1.3 s, 0.3 s of it
  the typing delay.
- The log can hold 200,000 lines, 3 times this one: expect about 3 times
  slower.
- Test with indexes on the same data: one VOD's traces in 3 ms, all the log
  lines in 17 ms. Writing gets about 30% slower (679 → 889 ms for all 64,046
  lines).

**Change.**

- `src/dev/collect/store-worker/dev-db.js`: version 2 of the dev database, with indexes on VOD and
  level. Existing lines are kept.
- Count requests per VOD as lines are written, instead of re-reading them all.
- Draw only the rows on screen: 5,000 rows are drawn at once today.

**Done when** a VOD or part search takes under 100 ms on this export, typing
delay aside. Word searches over everything will still read everything.

## 2. Honest signals

**Problem.** The page's warnings point at normal things.

**Evidence.**

- 12,879 rows of 62,676 are red (1 in 5). 10,313 of them are 403 answers to a
  request, which is just how Twitch says a file is deleted.
- Searching "503" finds over 1,200 rows. The log has no 503 answer at all: it
  matches part numbers, sizes and times.
- Searching `kamet0` and part 91 mixes two different VODs.
- The VOD filter never finds background traces (0 of 52 contain the folder
  name it looks for): they use Twitch's VOD id.
- The Trace tab opens on the oldest of the 5,000 newest rows.
- Compression is always described as "WebCodecs AudioEncoder", even in Firefox,
  which uses the WebAssembly encoder (`src/hook/recovery/compress-requests.js`).

**Change.**

- Red only for real failures: network errors, 429 and 5xx, a part that was
  restorable and not saved, a failed splice. Deleted files become grey.
- Filters for status, request kind, quality and "slower than".
- Pick a VOD from a list (channel, date, title), matched by folder and by id.
- Newest rows first. Name the encoder really used.

## 3. Overview tab

**Problem.** The four cards at the top missed the worst problem in this log.

**Evidence.** Five requests for a darkviperau VOD hung for 55 minutes and
blocked auto-save. The page shows them as ordinary rows. Finding them took a
script.

**Change.** A first tab that lists problems, worst first, each with its VOD, its
time and a link to the rows. First rules, with what they find in this log:

| Rule | In this export |
|---|---|
| A request over 30 s | 5, all 55 min |
| Sound lost between two checks | 0 |
| A part downloaded twice to save it | 20 files |
| VODs where every request failed | 17 VODs, 4,396 requests |
| No auto-save for over 50 min | 1 gap, 9.7 h |
| A run skipped because the last one wasn't over | 2 |
| Source downloaded although audio-only existed | to write: needs change 6 |

Below it, the totals: data downloaded by quality (about 54 GB here, 50 GB of it
Source), time per request (median and slowest 5%), and storage used.

The rules go in one file of plain functions (now `src/dev/analysis/findings/`, one file per group), so they
work on the live log and on an opened export, and can be unit-tested.

## 4. One page per VOD

**Problem.** A VOD's story is split over five tabs, and some VODs are missing.

**Evidence.**

- 24 of the 69 VODs traced aren't in the VODs tab. It only lists VODs with
  something saved, so the ones where everything was lost don't show.
- Most VODs listed have one check, shown as a table of one row.

**Change.** One list of every VOD traced, with its result: saved, partly saved,
all deleted, failed. Clicking one opens:

- **Timeline:** stream end, first muting seen, checks, saving, compression.
- **Part map:** one small square per muted part, colored by what happened.
  Click one for its full history.
- **Downloads:** by quality, and how long checking, saving and compressing took.
- **Its traces,** already filtered.

This replaces the VODs, Requests and Mute watch tabs.

## 5. Real auto-save runs

**Problem.** "Took" is the time to choose the VODs and send them, not the run.

**Evidence.** The run of 04:03 says "saving 9 VOD(s), took 3 s". The one at
14:26 says 4 s, but the log shows it finishing over a minute later.

**Change.** Give each run an id, carried by its traces. Each run then shows its
real duration, and opens into one bar per VOD: waiting, checking, saving,
compressing. Say why each recent VOD was taken or left out (already traced by
the background, shown nowhere today).

The "asleep or browser closed" message is a guess: also show installs and
browser starts inside the gap.

## 6. Record what 2.2.0 added

**Problem.** 2.2.0's changes can't be checked from a log yet.

**Change.** Trace these:

- How long a download waited because of the 45 MB limit, and the bytes held.
- Compression per stretch of parts: time, and one or two encoders. This is what
  would finally show the gain in Firefox.
- Whether the audio-only file existed when Source was downloaded.
- The settings in use, with every auto-save run.
- The extension's version on every line. No line has it today, so one log mixes
  versions without saying so.

Traces must stay cheap: skip them when nobody records, as now.

## 7. Open an export

**Problem.** An export can only be read with scripts or a text editor.

**Change.** An "Open export…" button, or drop the ZIP on the page: the same tabs,
filled from the file, with a clear banner saying it isn't live data. Open two
to compare them: downloads, times, parts lost, problems. That answers "is 2.2.0
better than 2.1.3?" in one look.

Everything is read locally: nothing is sent anywhere. The export format needs a
version number, and older exports such as this one must still open.

## 8. Live view

**Problem.** Only the background's lines appear as they come. The page, player
and auto-save lines, which are nearly all of them, need Refresh.

**Change.** A "Live" switch that asks for new lines every 2 seconds, only while
the page is visible. With it, a strip showing what runs now: the VOD, parts
done, downloads in flight, MB held.

It must not open a Twitch tab by itself, or keep the auto-save tab open.

## 9. Richer exports

**Changed on request:** the first idea was smaller exports. They hold more
instead, and always everything.

**Change.** On top of what exports had:

- `overview.txt`: the problems found and the totals, readable as it is.
- `tables/`: spreadsheets of every VOD, muted part, request, check, run and
  channel.
- Per VOD: its timeline, its part map, how each part is stored, and its test file.
- Raw logs, settings, auto-save state and what the tools found, so an opened
  export shows the same as the live page.

## 10. Catch crashes

**Problem.** If the extension's own code crashes, the dev log doesn't show it.

**Evidence.** Nothing in the code listens for uncaught errors or failed
promises, in the page, the player, the storage worker or the background. This
export has 0 warnings and 0 errors in 3 days: that can't tell "no crash" from
"crash not recorded".

**Change.** Record them in all four places, with the file and line, and list
them first in the Overview. Only the extension's own errors: Twitch's page has
many of its own, to be told apart by the script they come from.

## 11. Action buttons

**Problem.** The page can only look. Trying something again means opening the
VOD, or waiting for the next run.

**Change.** On a VOD's page:

- **Check again,** or check again ignoring what is remembered as deleted. The
  function to forget it exists (`clearGone`), with no button.
- **Save now,** and **Compress now.**
- **Open on Twitch** at a given part.

Each click is recorded as "asked from the Dev page", and opens the VOD's live
traces. None of them deletes saved sound.

## 12. Failure switches

**Problem.** The worst bugs need a bad moment: a dead connection, Twitch
overloaded, storage full. They can only be provoked by the automated tests, in a
test browser.

**Evidence.** The 55-minute hang was seen once, by luck. This log has no
429 or 5xx answer, so nothing in it shows how the extension copes with them.

**Change.** Switches in the Tools tab: Twitch busy (503), slow connection, a
connection that goes silent, browser storage full.

- They act on the extension's own downloads, never on Twitch's player.
- They turn off by themselves after 10 minutes, with a red banner meanwhile.
- A busy answer is made up by the extension: Twitch gets no extra request.
- The code is left out of release builds, like the Dev page.

## 13. Listen and check the sound

**Problem.** Nothing in the log says whether the sound is right. It says a part
was saved, not that it plays without a gap.

**Evidence.**

- In this log, all 344 parts played to the end came from Twitch's own files. No
  saved copy and no sound borrowed from another quality was ever played.
- While building compression, dropouts of about 10 ms were found at the joins
  between parts, and fixed. Nothing would notice if they came back.

**Change.**

- A play button on each saved part, with its waveform, and one to hear the join
  with the next part.
- An automatic check of a VOD's saved parts: can it be decoded, is the length
  right, is there a silence or a jump at a join. Results go to the Overview.
- Where Twitch still has the original, compare with it.

It runs only when asked: decoding a whole VOD takes time.

## 14. Channels tab

**Problem.** 2.2.0 remembers how long Twitch keeps each channel's sound, and
uses it to choose what to save first. No page shows it.

**Evidence.** In this export, michou still had 73 of 73 parts after 161 h, and
littlebigwhale had 42 of 108 after 2 h.

**Change.** One row per channel: the last checks (hours after the stream, and
what was left), how the extension ranks it, parts saved and lost, data
downloaded. Sort by "most at risk".

## 15. Benchmark button

**Problem.** The gain from two encoders was measured in Node, never in Firefox.

**Change.** A button that compresses the same 60 parts of generated sound with
one encoder, then two, and writes the time per part. It also times the storage
and shows how many processor cores the browser reports. Saved sound isn't
touched. The result is kept in the log, so exports carry it.

## 16. Storage tab

**Problem.** The database can't be seen without the browser's own tools, and
nothing checks it.

**Change.**

- Size of each part: sound, remembered deletions, dev log, against the browser's
  limit.
- A health check: sound without its size entry or the reverse, VODs without
  parts, parts that can't be read, VODs still waiting to be compressed.
- It only reports. A "Repair" button can come later, once real problems are
  known.

## 17. Make a test from a VOD

**Problem.** When a VOD goes wrong, the cause has to be rebuilt by hand in
`test/simulation/simulation.test.mjs`. Its three made-up VODs know 720p60 and Source,
but no "-unmuted" backup, though real VODs often have one.

**Change.** A button on a VOD's page that writes a small file: which parts were
muted, and which files Twitch had, as the checks saw them. The simulation then
plays that VOD again. No sound, title or channel name in it.

Files the check never asked about are unknown: the test must say so when it
meets one, not guess.

## 18. Problem alerts

**Problem.** You have to open the page to learn that something broke.

**Change.** In the dev version, the icon shows a mark when a rule of the
Overview finds a new serious problem: a crash, a hang, sound lost. Opening the
page clears it. Off with one switch.

## Tests

- Unit tests for each rule, the indexes, the update of an existing dev
  database, and opening an old export.
- One browser test that opens the page on a small sample log and checks every
  tab. The page has none today, only unit tests.
- The failure switches are off by default, turn off by themselves, and are not in
  the release build.
- The release build must still contain no Dev page file: add a check to
  `build.mjs` that fails if one does.

## Not planned

- **Sending logs anywhere.** Exports stay files you choose to share.
- **A charts library.** Plain HTML and SVG are enough for bars and squares.
- **Dev tools in the release.** The menu's diagnostic report covers users.

## Measured once built

| | Before | Now |
|---|---|---|
| Open the export of 2026-12-12 | 1.8 s | 0.3 s |
| Show a tab, or search it | 1.2 to 1.3 s | 3 to 70 ms |
| One VOD's traces, live in Chrome | not measured | about 110 ms |
| Red rows in that export | 12,879 | 5 |

- **Two encoders:** 1.4 times as fast in Firefox, 2 times in Chrome (60 parts).
- **To look into:** the sound check finds a very short silence at 13 to 23 of
  about 835 joins between parts compressed by Chrome. None in Firefox (only
  about 130 such joins tested), none
  between parts that aren't compressed.
