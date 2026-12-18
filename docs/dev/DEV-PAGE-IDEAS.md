# Dev page: 97 ideas, in priority order

Written 2026-12-14, after `PLAN.md` and `DEV-PAGE-PLAN.md` (both built). Reordered the
same day after reading a real export (below). Priorities 1 to 3,
all of "deeper analysis" (45 to 74) and what it needed (4, 6, 8, 10, 29, 41) are built;
the rest are ideas, not a plan. Everything is for the dev version and stays on
`dev-debugging`.

**How they are ordered.** First what the page shows wrongly or not at all, then what
keeps data that would otherwise be lost, then tools to find causes. Ideas that need
another one come after it.

**Columns.** *Size* is a guess: S is an hour or two, M about a day, L several days.
*Needs* gives the **priority number** of what should be built before. *Id* is the
number the idea had when it was first proposed (101 to 110 come from the export).

**Only for viewing.** The page is for seeing what happened. 13 ideas for testing or
trying things out were removed on request, so some ids are missing.

## What the export of 2026-12-14 showed

Firefox, 2.2.1, 19 hours of log, and auto-save's own records of 7 days. One computer
and one day: rare failures can't be judged from it.

| Seen | Why it matters | Idea |
|---|---|---|
| 4,121 of 10,274 muted parts (40%) were already gone when auto-save last checked them. The page says "Lost: 0" | The biggest problem is invisible | 2 |
| 34 of 89 VODs with muting had nothing left. 33 of them (3,381 parts) aren't listed, or say "Not checked" | The data is in the export, the page doesn't use it | 1 |
| All 48 "hung" requests were going on while the computer slept | False alarms | 3 |
| One VOD's compression reads 28 s per part, the others 0.07 to 0.2 s: it slept too | The Speed tab shows a slowdown that never happened | 3 |
| Nothing ran from 16:33 to 19:31 UTC and no sleep is recorded: no Twitch tab noted it | That gap can't be explained | 4 |
| Asleep most of the night, awake about 12 s at a time | Explains late checks better than any setting | 8, 24 |
| Checks for files other than the Source original: for TS VODs, 2,619 of 2,620 found nothing (48% of all requests). For MP4 VODs, 216 of 222 found one | The container decides what is worth asking | 10 |
| 4.8 GB downloaded to store 200 MB, 4.3 GB of it Source | Worth knowing why, per VOD | 21 |
| In some blocks of 18 muted parts the first ones survive and the rest are gone | A clue about how Twitch deletes | 22 |
| No crash, player error, encoder restart or stuck compression | Ideas about those can wait | |

## 1. Do first: show what really happened

| Priority | Idea | What it does | Size | Needs | Id |
|---:|---|---|:---:|---|---:|
| 1 | **Show every VOD auto-save knows** (built) | Adds the VODs of auto-save's own records (7 days). Today 33 VODs that lost everything are left out or say "Not checked" | M | | 101 |
| 2 | **Count sound gone before the first check** (built) | A loss of its own, per VOD, channel and in all. Today "lost" only counts what went between two checks | S | 1 | 102 |
| 3 | **Take sleep out of every time** (built) | Requests, compression, the Speed tab and the problem rules count the computer's sleep as work or as a hang | M | | 103 |
| 4 | **Know about sleep without a Twitch tab** (built) | The background works it out from its own clock and alarms. Today only an open Twitch tab records it | M | | 104 |
| 5 | **Clearer results than "Not checked"** | Still live, nothing muted, muted but not checked yet, checked earlier | S | | 106 |
| 6 | **Long-term archive** (built) | Keeps one small record per VOD for good: ended, muted, checked, saved, lost. Today most of it goes after 7 days | M | 1 | 3 |
| 7 | **Why was this lost?** | One sentence per lost part or VOD: computer asleep, noticed late, checked late, or gone within minutes | M | 2, 3 | 2 |
| 8 | **Coverage calendar** (built) | Hour by hour over the dates: running, asleep, browser closed, streams ending | S | 4 | 9 |
| 9 | **One cause, one row** | Problems with the same cause shown together: "the computer slept: 2 hangs, 1 failed VOD, 4 gaps, 5 late alarms" | M | 3 | 105 |
| 10 | **Wasted requests** (built) | Which files never find anything, per container, quality, channel and age | S | | 10 |
| 11 | **An export that survives a failure** | If the traces or Twitch's answers can't be read, exports the rest instead of nothing | S | | 73 |
| 12 | **"What's missing" in exports** | Lists what couldn't be read. Today a VOD's saved parts can be skipped without a word | S | | 74 |
| 13 | **Export version check** | Warns when an export comes from a newer format | S | | 76 |
| 14 | **Live totals in exports** | Uses the live summaries as well as those rebuilt from the traces, and flags differences | S | | 75 |
| 15 | **Mark a problem as known** | Hides it with a reason. It comes back in a later version, or if it gets worse | S | | 98 |

## 2. Next: find causes faster

| Priority | Idea | What it does | Size | Needs | Id |
|---:|---|---|:---:|---|---:|
| 16 | **What was happening then?** | From any line, everything within 10 s before and after, in every context | S | | 32 |
| 17 | **Record mode** | Record, reproduce the bug, stop: an export of only that period | S | | 42 |
| 18 | **Copy for a bug report** | A short Markdown summary of a problem, VOD or run: version, browser, facts, key traces | S | | 4 |
| 19 | **Graph: channel × age heatmap** | How much sound is left, per channel and hours since the end | S | 2 | 54 |
| 20 | **What do the failures share?** | Failed against successful parts: quality, container, channel, age, hour | M | 2 | 36 |
| 21 | **Where the downloaded data goes** | Per VOD and quality: downloaded against stored, why that file was chosen, and whether the VOD was subscriber-only | M | | 109 |
| 22 | **Muted blocks** | Parts grouped as Twitch mutes them (often 18 in a row), and which parts of a block went first | S | | 108 |
| 23 | **Graph: VOD strip** | The whole VOD as one bar: muted, saved, lost and watched stretches, with zoom | M | | 63 |
| 24 | **Awake moments** | During a night's sleep, each short wake-up: how long, what ran, what it had no time for | M | 4 | 107 |
| 25 | **Graph: problems over time** | One row per rule, one dot per occurrence, with version lines | S | | 71 |
| 26 | **Period covered** | On every tab: since when the log, totals and mute timelines go back, and what is older or missing | S | | 110 |
| 27 | **Twitch change detector** | Alerts when a playlist or API reply has a new shape: unknown tag, missing field, new quality or file suffix | M | | 5 |
| 28 | **Must-never-happen checks** | Rules checked while it runs, e.g. "a saved part never disappears without a reason". Breaking one records the full context | M | | 96 |
| 29 | **Graph: survival curves** (built) | Muted sound still on Twitch by hours since the end, one line per channel | S | 2 | 53 |
| 30 | **AI-ready summary** | One short Markdown file in the export: facts, problems, key traces, where to look | S | 18 | 91 |
| 31 | **Build the archive from exports** | Merges old exports without duplicates, to recover history past 7 days | M | 6 | 84 |
| 32 | **Your note in exports** | "What I did, what I expected", shown first when opened | S | | 81 |
| 33 | **Export only this** | One VOD, run, problem or period. Everything stays the default | M | 11 | 78 |
| 34 | **Export that is safe to share** | Channels, titles and VOD ids replaced by stable fake names | M | 11 | 79 |
| 35 | **Automatic export** | Daily, or on a serious problem. Keeps the last few | M | 11, 12 | 83 |
| 36 | **Part inspector** | One part from start to finish: files asked, download, splice, storage, playback | M | | 11 |
| 37 | **Group similar errors** | One row per distinct error, with first seen, last seen and versions | S | | 14 |
| 38 | **Find the first bad one** | When a problem first appeared, and what changed just before | S | | 35 |
| 39 | **Regression alert** | Warns when a new version is worse on the Speed tab's rates | S | 3 | 25 |
| 40 | **Graph: latency heatmap** | Time across, duration up, colour for count: shows slow periods a median hides | M | 3 | 58 |
| 41 | **State snapshots** (built) | Saves the State tab automatically when a serious problem appears | M | | 37 |
| 42 | **Player error evidence** | On "Error #3000", keeps the parts around it, to look at after Twitch deletes them | M | | 50 |
| 43 | **Missed VODs** | Recent VODs no run ever checked, and why | M | 1 | 8 |
| 44 | **Overlay on the Twitch player** | Current part, where its sound came from, next muted parts, buffer, last error | M | | 94 |

## 3. Then: deeper analysis

| Priority | Idea | What it does | Size | Needs | Id |
|---:|---|---|:---:|---|---:|
| 45 | **Graph: Overview sparklines** (built) | A tiny trend inside each card | S | | 72 |
| 46 | **Graph: 24 h × 7 days grid** (built) | The same by hour and weekday: when you are usually not covered. | S | 8 | 70 |
| 47 | **Playlist diff** (built) | Twitch's playlist beside the rewritten one, or two dates compared | S | | 12 |
| 48 | **Deadline per VOD** (built) | "Probably gone in about 2 h", from the channel's history | M | 6 | 6 |
| 49 | **Channel page** (built) | Survival curve, usual stream hours, muting delay, all its VODs | M | 6, 29 | 7 |
| 50 | **Graph: storage growth** (built) | Used space over weeks, with the limit and deletions | S | 6 | 68 |
| 51 | **Storage forecast** (built) | "Full in about 12 days", and what would be deleted first | S | 50 | 24 |
| 52 | **Graph: restorable over time** (built) | One VOD's falling line at each check, with its saves | S | | 64 |
| 53 | **Graph: noticed vs. lost** (built) | One dot per VOD: how late it was checked against how much was lost | S | 2 | 55 |
| 54 | **Graph: success by file and age** (built) | Quality and suffix against VOD age: which requests are worth making. | S | 10 | 61 |
| 55 | **Graph: answers over time** (built) | 200, 403/404, 429/5xx and network errors, stacked | S | | 60 |
| 56 | **Graph: saved and lost per day** (built) | Stacked columns, with version changes marked | S | 6 | 57 |
| 57 | **Live state in exports** (built) | Tabs, locks, alarms, queues and compression steps at the time of the export | M | 41 | 77 |
| 58 | **Storage change log** (built) | Every write or deletion of saved sound, with who did it and why | M | | 41 |
| 59 | **Stuck detector for everything** (built) | The compression stall check, for checks, saves, storage calls and locks too | M | | 40 |
| 60 | **Unanswered messages** (built) | Every request between contexts with no reply, a late one or an error | M | | 34 |
| 61 | **Job inspector** (built) | A live job's parts: state, place in the queue, what each waits for | S | | 39 |
| 62 | **Log story** (built) | Thousands of traces folded into about 20 plain lines that open their details | M | | 51 |
| 63 | **Write your own rules** (built) | Try a problem rule on the live log and opened exports before keeping it | M | | 97 |
| 64 | **Conflict detector** (built) | Spots other extensions that also replace `fetch` or the player's worker | M | | 95 |
| 65 | **Run diff** (built) | Two runs side by side: VODs, timings, decisions | M | | 13 |
| 66 | **All contexts on one timeline** (built) | A lane each for background, page, player worker and storage worker, with messages | M | 60 | 33 |
| 67 | **Lock history** (built) | Who held each lock, for how long, and who waited | M | | 38 |
| 68 | **Graph: queue depth** (built) | Running and waiting checks, downloads and held MB, with the 45 MB limit | M | | 62 |
| 69 | **Graph: player buffer** (built) | Seconds buffered, with stalls, jumps and spliced parts | M | | 65 |
| 70 | **Command-line reader** (built) | `node scripts/read-export.mjs file.zip --problems`, reusing the import code | S | | 92 |
| 71 | **What's new since the last export?** (built) | New, fixed and worse problems | M | | 88 |
| 72 | **Join explorer** (built) | Every suspicious join in a list, playable in order. For the short silences in Chrome | M | | 19 |
| 73 | **Automatic sound check** (built) | Tests a few random saved parts after each run | M | | 18 |
| 74 | **Graph: compression speed over a session** (built) | Time per part, in order. A slow rise before a restart is a clue to the Firefox problem | S | | 69 |

## 4. Later: comfort, special cases and big projects

| Priority | Idea | What it does | Size | Needs | Id |
|---:|---|---|:---:|---|---:|
| 75 | **Saved trace filters** | Names your searches, with an address for each | S | | 16 |
| 76 | **Command palette** | Ctrl/Cmd+K to any VOD, channel, run or action | S | | 17 |
| 77 | **Bookmarks and notes** | Pins a trace, run or VOD with a comment, also in exports | S | | 15 |
| 78 | **Export preview** | Contents, size, period covered and what is personal, before saving | S | 33 | 80 |
| 79 | **Remember opened exports** | They stay open when the page reloads | S | | 85 |
| 80 | **Export library** | Date, version, problems and notes of each export, with search | M | 79 | 86 |
| 81 | **Standalone report** | A `report.html` with the overview and graphs, readable without the extension | M | | 90 |
| 82 | **Conditional capture** | "When a part takes over 10 s, keep the full detail" | M | | 46 |
| 83 | **From trace to code** | Each trace links to the line that wrote it; crashes show the original code | M | | 100 |
| 84 | **Cause chain** | Walks back from a failure: not saved ← download dropped ← 45 MB limit full ← slow request | L | 9, 59, 60 | 31 |
| 85 | **Memory over time** | Held bytes and, in Chrome, heap size | M | | 23 |
| 86 | **Graph: where parts go** | Muted → restorable → saved → compressed, with the losses at each step | M | | 56 |
| 87 | **Graph: latency curves by version** | Two versions overlaid | M | 6 | 59 |
| 88 | **Compare more than two exports** | Trends across many exports or versions | M | 80 | 87 |
| 89 | **Media file inspector** | A part's boxes or packets, timestamps, codecs and tracks, with anything odd marked | L | | 48 |
| 90 | **Before/after splice** | Twitch's muted file beside the one given to the player | M | 89 | 49 |
| 91 | **Graph: loudness along the VOD** | Makes silent or oddly loud saved parts stand out | M | | 66 |
| 92 | **Chosen sound in exports** | A few suspicious parts, to play and inspect later. Off by default | M | 34 | 82 |
| 93 | **The dev tools' own cost** | Time and storage used by the logging itself | S | | 26 |
| 94 | **What's unusual here?** | Lines rare in normal runs, and expected lines that are missing | M | 62 | 52 |
| 95 | **Time machine** | A slider that shows the whole page as it was known at that moment | L | 6, 41 | 93 |
| 96 | **Audio/video sync check** | Measures drift where sound was put in | L | | 22 |
| 97 | **Graph: spectrogram** | Saved and original side by side, to see what compression removed | L | | 67 |

## For every graph

Build the first two with the first new graph (priority 19), since all of them use
these:

- **Click to open** (built)**:** a dot opens its VOD, a bar opens its traces.
- **Markers** (built)**:** new version, sleep, browser restart, failure switches.
- **Drag to zoom**, with the period applied to the whole page.
- **An opened export drawn behind** the live data, to compare.
- **Save as PNG**, for bug reports.

Plain SVG, no charts library (as `PLAN.md` decided).

## Left out of an earlier plan

`DEV-PAGE-PLAN.md` left out automatic sound checks (73), missed VODs (43), memory
over time (85) and "copy for a bug report" (18). They are listed again here on
purpose, to be decided again.
