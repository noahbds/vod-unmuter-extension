# Plan: the Dev page, second round

Follows `PLAN.md` (built 2026-12-12). Everything here is for the dev version and
stays on `dev-debugging`. What shared files record costs nothing in a release.

**Goal.** Say what really happened, not what was guessed. Two runs of 2026-12-13
were drawn as 30 minutes of "Compressing". They were a compression that never
answered, cut by the 30-minute limit in `src/extension/bridge.js`, whose result
was thrown away.

## 1. Record what is missing

| What | Where | Why |
|---|---|---|
| How a run's compression ended: done, timed out, failed | `bridge.js`, `background.js` | A timeout looked like work |
| Where compression is, per encoder: VOD, part, step | `store/compress-db.js` | Says which step hangs |
| A stall: the same step for 1, 5, 15 min | `dev/store-tools.js` | Evidence, and an alert |
| Wait for a slot, download time, wait to store | `probe-resolver.js`, `save-jobs.js` | "Time per request" stopped at the headers |
| Each auto-save step's real start and end | `dev/aggregate.js` | Phases were laid end to end |
| The player's own errors: where, which part, how it was made | `dev/hook-tools.js` | "Error #3000" left no trace |
| Totals per day and version | `dev/aggregate.js`, `store/dev-db.js` | Trends, kept after the log's 7 days |
| Background restarts, how late alarms ring | `dev/background-tools.js` | Explains late runs |

## 2. Work out

- `dev/race.js`: per VOD, stream ended → muted → noticed → checked → saved, and
  how much was still on Twitch at each check.
- `dev/perf.js`: a run's requests as a waterfall, how many ran at once, where the
  time of a saved part goes.
- `dev/findings.js`: new rules for a compression that timed out, stalled, or left
  VODs waiting, for sound saved late, and for late alarms. Old runs whose
  compression took 30 min sharp are recognised too.

## 3. Pages

| Tab | Shows |
|---|---|
| Overview | As before, with the new problems |
| Auto-save runs | All runs on one time axis, then one row per run. A click opens the run |
| One run (`#run=`) | Facts, true timeline with sleep cut out, VODs, requests, time per part, compression, decisions, traces |
| Race | Delays from the stream's end to saved, and how long sound survives |
| Speed | Where time goes, latency by kind, trends by day and version |
| Compression | What it is doing now, what waits, every past one, stalls, encoder restarts |
| VODs | Every VOD, and those auto-save leaves alone: why, how much was watched, "Allow again" |
| One VOD | As before, with its playback: each part given and how, quality changes, jumps, waits, pauses, errors |
| State | Alarms, locks, tabs, queues, background restarts |

Channels, Log, Trace, Storage, Tools and Compare stay.

**Rules for the runs page.** One scale per chart, always labelled. Saving and
compressing are separate numbers: only saving is a race. Plain words for what
started a run. Nothing inferred is drawn as measured.

## 4. Controls

- Run now, with or without older VODs. Preview: what a run would pick, and why,
  changing nothing.
- Compress what waits. Close the work tab. Forget a stuck lock.
- A failure switch that makes compression stop answering.

## Not here

Why the encoder goes silent in Firefox. 2.2.1 starts it again after 30 s (a
release change); the encoder restarts record when, and after how much work.

Ideas left out: automatic sound checks, missed VODs, memory over time, "copy for
a bug report".

## Tests

Unit tests for each record, rule and calculation; the export and its import; the
release build without dev tools. The page itself in a browser, on the sample
export of 2026-12-12 and on made-up runs.
