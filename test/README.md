# Tests

## Unit tests

No browser, no network, about a second; Node 22 or later. They cover the code
that needs no Twitch: MPEG-TS and ADTS parsing and splicing, saved audio
accounting, backup files, what the UI is told, the background's auto-save
logic, and the built `hook.js` run in a fake page and player worker.

```bash
npm test      # from the repository root
```

GitHub Actions runs them on every push and pull request.

## Browser tests

The real extension on live Twitch VODs (found at run time, since VODs age),
in Chrome for Testing and Firefox. Every test also fails if the extension
writes a warning or an error to the console that the test doesn't expect. A
test is skipped (not failed) when no suitable VOD exists.

```bash
cd test
npm install
npx playwright install chromium   # once
node twitch-check.cjs             # does Twitch still work as expected? (20 s)
node run.cjs --quick              # main tests (about 4 min)
node run.cjs                      # everything, Chromium + Firefox (about 15 min)
node run.cjs two-tabs backup      # only some tests
node run.cjs --no-firefox         # Chromium only
node store-screenshots.cjs [VOD id]  # retakes assets/art/screenshots/screenshot-1…5.png (build first; --menu: only the menu ones)
```

Known: `live-checking` fails (it also fails on 1.7).

## Before a release

Run these first, then follow docs/RELEASE.md:

1. `node twitch-check.cjs`: if a check fails, Twitch changed something the
   extension relies on: fix that first.
2. The unit tests.
3. `node run.cjs` (everything).
