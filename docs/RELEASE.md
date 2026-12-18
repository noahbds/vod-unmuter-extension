# Release checklist

Do these in order for every version. Releases are made from `main`, never from
`dev-debugging`.

## When work on a version starts

- [ ] Bump the version in `manifest.json`, `package.json` and
      `package-lock.json` (`npm version x.y.z --no-git-tag-version` changes
      the last two), and the zip names in `README.md`.
- [ ] Add a `## x.y.z (in progress: not released yet)` section to
      `CHANGELOG.md`.
- [ ] `npm run check-version` checks all of these.

## Before releasing

1. **Build and check:**

   ```bash
   npm ci && npm run check-version && npm run check
   ```

   `npm run check` builds, lints (0 errors and 0 warnings expected), checks
   the comment rules and runs the tests (`test/`, kept locally).

2. **By hand, in both browsers** (5 min), with the builds in `dist/`:
   - [ ] a recent VOD: counter, green seek bar, hover a part, panel;
   - [ ] an old VOD: verdict "Twitch deleted the original sound…";
   - [ ] the menu: status OK, saved list, Back up… page;
   - [ ] the console (F12) shows no `[VOD Unmuter]` warnings.

3. **Texts:**
   - [ ] `CHANGELOG.md`: remove "in progress", add the date.
   - [ ] `docs/STORE_LISTING.md`: description, release notes, and a
         justification for any new permission.
   - [ ] `PRIVACY.md`: anything new stored or sent? Update the date.

## Publishing

1. **Commit, tag `vx.y.z`, push.** Commit before building the zips: the
   source zip only has files tracked by git. The privacy policy URL must
   work.

2. **Firefox (addons.mozilla.org):** on the add-on's page, **Upload a New
   Version**.
   - [ ] At the first step, check that **On this site** is chosen. The page
         may pre-select *On your own* (self-distributed, "Self") after an
         upload made that way.
   - [ ] Upload `dist/twitch-vod-unmuter-firefox-x.y.z.zip`.
   - [ ] When asked for source code (the bundles are built with esbuild),
         upload `dist/twitch-vod-unmuter-source-x.y.z.zip`.
   - [ ] Add the release notes.
   - [ ] Once Mozilla approves it, download the signed `.xpi` from that
         version's page.

3. **Chrome Web Store:** upload `dist/twitch-vod-unmuter-chrome-x.y.z.zip`,
   with the release notes.

4. **GitHub release** for the tag `vx.y.z`: the release notes, the three zips
   (Chrome, Firefox, source) and the signed `.xpi`. The README's install
   steps link to it for Firefox.

## Never sign as self-distributed

Don't sign a version as self-distributed (*On your own*, or
`web-ext sign --channel unlisted`). Users of addons.mozilla.org don't get it.
And a version number is accepted only once per add-on ("version already
exists"), so that number can then never be published on addons.mozilla.org.
3.0.1 and 3.0.2 were lost this way, which is why Firefox went from 3.0.0 to
3.0.3 while Chrome didn't; 3.1.0 puts both on the same number again.
