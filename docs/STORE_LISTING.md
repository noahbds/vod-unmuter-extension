# Chrome Web Store listing: texts to paste

Each section matches a field of the developer dashboard.

---

## Fiche produit (Store listing)

**Catégorie:** Outils (or Divertissement)
**Langue:** anglais

### Description

```
Twitch VOD Unmuter brings back the sound in the muted parts of Twitch VODs.

When Twitch mutes part of a VOD (usually because of music), it keeps the original audio on its servers for a while: from minutes to several weeks after the stream, depending on the channel. Twitch VOD Unmuter finds that audio and plays it right in the normal Twitch player. It can also save it on your computer, so the VOD stays unmuted after Twitch deletes the originals.

FEATURES

• Automatic: open a VOD and the muted parts play with sound. Nothing to click.
• Every quality as a backup: Twitch keeps a separate copy per quality and deletes them separately. If the quality you watch lost a part, the sound is taken from another quality, and the picture stays in yours.
• Counter in the player, next to the settings button: how many muted parts were unmuted. Hover it for details and the list of every muted part.
• Green seek bar: unmuted parts in green, still-muted parts in red. Hover one to see its time, where its sound comes from, whether it's saved, and why it's still muted if it is.
• Clear explanations: the counter's panel says why a VOD isn't fully unmuted (e.g. "Twitch deleted the original sound: the stream ended 3 days ago") and offers to auto-save that channel's next VODs.
• Fast: an estimate within seconds, then every muted part is checked. VODs whose sound Twitch deleted long ago are recognized in seconds, and opening a VOD again is almost instant.
• Save audio for later: keeps the sound of muted parts on your computer, compressed to about 0.75 MB per muted minute, with a storage limit and automatic deletion after the delay you choose. Save the whole VOD, or only the parts ahead of where you are (handy when you resume a stream you watched live).
• Saved audio in the menu: search, sort and filter it, pin the VODs to keep forever, export or delete several at once, and undo a deletion for 30 seconds.
• Auto-save channels: add your favorite channels, or turn on "Channels I follow", and their new VODs (and live streams) are saved without you opening them. Leave out or pause the channels you don't want, or paste the link of any VOD to save it. Optional notifications when it's done.
• Backups: export your saved audio to a file and import it again, in the same browser or another one.

GOOD TO KNOW

• Restoring only works while Twitch still has the original audio (from minutes to several weeks after a stream, depending on the channel), or if the extension saved it before. That's what auto-save is for.
• Works on VODs of streams that are still live.
• Subscriber-only VODs work when you're logged in to Twitch with a subscribed account.
• Twitch VOD Unmuter is not affiliated with or endorsed by Twitch.

FAQ

Why is this older VOD still muted?
Twitch deletes the original sound of muted parts from minutes to several weeks after a stream, depending on the channel. After that, only audio the extension saved before can restore it. Add the channels you watch to auto-save so their next VODs are saved in time. Hover a red part of the seek bar to see why it is still muted.

Does it work with subscriber-only VODs?
Yes, when you're logged in to Twitch with a subscribed account.

Why doesn't it work on embedded players or the mobile site?
Twitch only gives the original sound to www.twitch.tv. The counter offers to open the VOD there.

Something is wrong?
The extension's menu shows a status line and has a "Copy diagnostic report" button to paste in a GitHub issue.

PRIVACY

Everything stays in your browser. No account, no server, no analytics, no tracking. The extension only talks to Twitch. Privacy policy: https://github.com/noahbds/vod-unmuter-extension/blob/main/PRIVACY.md
```

### Images

| Field | File |
|---|---|
| Icône du magasin (128×128) | `assets/icons/icon-128.png` |
| Captures d'écran (1280×800, up to 5, in this order) | `assets/art/store/store-1280x800.png`, `assets/art/screenshots/screenshot-1-seekbar.png`, `assets/art/screenshots/screenshot-2-tooltip.png`, `assets/art/screenshots/screenshot-3-saved.png`, `assets/art/screenshots/screenshot-4-settings.png` (or `assets/art/screenshots/screenshot-5-autosave.png`) |
| Petite image promotionnelle (440×280) | `assets/art/store/store-440x280.png` |
| Bannière extra large (1400×560, optional) | `assets/art/store/store-1400x560.png` |

### URLs

- **URL de la page d'accueil:** `https://github.com/noahbds/vod-unmuter-extension`
- **URL de l'assistance:** `https://github.com/noahbds/vod-unmuter-extension/issues`

**Contenu réservé aux adultes:** leave unchecked.

---

## Confidentialité (Privacy practices)

### Description de l'objectif unique

```
Restore the audio of muted segments in Twitch VODs. The extension plays Twitch's original, unmuted audio in the Twitch player while it still exists, and keeps a local copy of it so the VOD stays unmuted after Twitch deletes the originals. All its features (unmute counter, seek bar colors, saving, auto-save of chosen channels, backup and restore of saved audio) serve this single purpose.
```

### Justification de l'autorisation storage

```
Stores the user's settings (on/off switches, saved audio quality, storage limit, how long saved audio is kept), the lists of channels the user added to auto-save or left out of it, the list of channels the user follows on Twitch (only with "Channels I follow" on), each channel's own options (paused, how long its audio is kept), and what the extension's menu shows: the auto-save status and recent activity, the list of saved VODs, channel names and picture addresses, and the audio just deleted, so that it can be undone for 30 seconds. Nothing is sent anywhere.
```

### Justification de l'autorisation notifications

```
Optional, off by default: when the user turns on "Notifications" in the extension's menu, it shows a notification when auto-save has saved the muted parts of a VOD from a channel the user chose, or could not save them (storage limit, subscriber-only VOD). Nothing else is ever notified.
```

### Justification de l'autorisation alarms

```
Runs the auto-save check every 20 minutes, only when the user has added channels to auto-save. While one of those channels is live and for 3 hours after its stream ends, it also asks Twitch's API every 2 minutes whether the VOD has been muted (every 30 seconds just after the end, and up to 12 hours for channels whose sound disappears fast), since Twitch mutes VODs minutes after a stream ends, and saves new muting at once. Twitch deletes the original audio of muted VOD parts, often within a day of the stream, so the extension must check periodically for new VODs of those channels and save their audio in time, even when the user doesn't open them. One more alarm deletes saved audio 30 seconds after the user deletes it in the menu, which leaves time to undo it.
```

### Justification de l'autorisation d'accès à l'hôte

```
www.twitch.tv, m.twitch.tv and player.twitch.tv: the content scripts run on Twitch's VOD player to replace muted video segments with the original audio, to show the unmute counter and seek bar colors, and to store saved audio in twitch.tv's local browser storage (and export or import it on a twitch.tv page, since that's where it is stored). gql.twitch.tv: the background script asks Twitch's API for the recent VODs of the channels the user added to auto-save, and for the names and pictures of the channels shown in the menu. The extension runs on no other website and contacts no server other than Twitch.
```

### Consommation des données (what to tick)

| Category | Tick? | Why |
|---|---|---|
| Informations permettant d'identifier personnellement l'utilisateur | No | |
| Information sur la santé | No | |
| Informations financières et de paiement | No | |
| **Informations d'authentification** | **Yes** | Auto-save reads the Twitch login token in the twitch.tv page to get access to subscriber-only VODs and, if the user turns on "Channels I follow", to read the channels they follow. It's sent only to Twitch, never stored or shared |
| Communications personnelles | No | |
| Localisation | No | |
| Historique Web | No | |
| Activité de l'utilisateur | No | |
| **Contenu du site Web** | **Yes** | The audio of Twitch VODs is saved locally in the browser |

Tick all three certifications ("Je ne vends ni ne transfère…", "Je n'utilise ni ne transfère…" ×2): they're all true.

### Règles de confidentialité (privacy policy URL)

```
https://github.com/noahbds/vod-unmuter-extension/blob/main/PRIVACY.md
```

This only works once `PRIVACY.md` is pushed to GitHub and the repository is public.

---

# Firefox Add-ons (addons.mozilla.org)

### Summary (250 characters max)

```
Restores the sound in muted parts of Twitch VODs, using Twitch's original audio while it still exists. Saves it on your computer so VODs stay unmuted after Twitch deletes the originals, and can auto-save your favorite channels.
```

### Description (Markdown, 250 first characters matter most)

```
**Brings back the sound in the muted parts of Twitch VODs.** Twitch keeps the original audio for a while after a stream: VOD Unmuter plays it right in the normal Twitch player, and can save it so the VOD stays unmuted after Twitch deletes it.

**How it works**

* **Automatic:** open a VOD and the muted parts play with sound. Nothing to click.
* **Every quality as a backup:** Twitch keeps a separate copy per quality and deletes them separately. If yours lost a part, the sound comes from another quality; the picture stays in yours.
* **Counter in the player**, next to the settings button: how many muted parts were unmuted, with details and the list of every muted part.
* **Green seek bar:** unmuted parts in green, still-muted ones in red. Hover a part to see where its sound comes from, whether it's saved, and why it's still muted if it is.
* **Clear explanations:** the panel says why a VOD isn't fully unmuted (e.g. "Twitch deleted the original sound of 12 parts: the stream ended 3 days ago").

**Keep the sound for later**

* **Save audio:** the whole VOD, or only the parts ahead of where you are (handy to resume a stream you watched live). Storage limit and automatic cleanup.
* **Auto-save channels:** new VODs of the channels you choose (or of every channel you follow) are saved in the background, even if you don't open them. Pause a channel, or paste the link of any VOD to save it. Optional notifications.
* **Saved audio list:** search, sort and filter it, pin the VODs to keep, undo a deletion for 30 seconds, export to a file and import it in another browser.

**Good to know**

* Restoring only works while Twitch still has the original audio (from minutes to several weeks after a stream, depending on the channel), or if it was saved before. That's what auto-save is for.
* Subscriber-only VODs work when you're logged in with a subscribed account.
* Embedded players and the mobile site can't be unmuted: Twitch only gives the original sound to www.twitch.tv.
* Not affiliated with or endorsed by Twitch.

**Privacy:** everything stays in your browser. No account, no server, no analytics, no tracking. The extension only talks to Twitch.
```

### Other fields

| Field | Answer |
|---|---|
| Ce module est expérimental ? | No |
| Nécessite un paiement… ? | No |
| Catégories (up to 3) | **Photos, musique et vidéos** · **Jeux et divertissements** |
| E-mail d'assistance | Optional: leave empty, or an address you want to make public |
| Site d'assistance | `https://github.com/noahbds/vod-unmuter-extension/issues` |
| Licence | **Licence MIT** (same as the `LICENSE` file) |
| Ce module a une politique de confidentialité ? | Yes: paste the content of `PRIVACY.md` |

### Notes aux testeurs (reviewer notes)

```
Every script is bundled with esbuild (unminified, names kept; comments are removed) from the ES modules under src/: hook.js (entry src/hook/hook-page.js), ui.js (src/ui/ui.js), background.js (src/background/background.js), bridge.js (src/bridge/bridge.js), pages/menu/menu.js and pages/welcome/welcome.js (src/pages/). HTML, CSS, icons and LICENSE are copied as they are. One third-party file is copied unchanged from npm: aac-encoder.js is node_modules/@mediabunny/aac-encoder/dist/bundles/mediabunny-aac-encoder.worker.js (version 1.66.6, pinned in package-lock.json; source: https://github.com/Vanilagy/mediabunny/tree/main/packages/aac-encoder). It's FFmpeg's AAC encoder built to WebAssembly (MPL-2.0; FFmpeg LGPL-2.1, licenses in licenses/aac-encoder/), used only to compress saved audio, because Firefox's WebCodecs has no AAC encoder. It's web-accessible for www.twitch.tv only: the extension's storage worker on twitch.tv fetches it and runs it in a worker of its own. The source code is attached (twitch-vod-unmuter-source-<version>.zip). To rebuild with Node 22+: npm ci && npm run build, which gives the same files in dist/firefox. Source repository: https://github.com/noahbds/vod-unmuter-extension

How to test (no Twitch account needed):
1. Open a Twitch VOD that ended less than ~10 hours ago and has muted parts (red marks on the seek bar). Muted parts play with sound; a counter "restored / muted" appears next to the player's settings button.
2. Open an older VOD (several days): the counter shows 0 / N and its panel explains that Twitch already deleted the original audio.
3. Extension menu: settings, auto-save channels, saved audio, Help (status, diagnostic report).

Why some code looks unusual:
- hook.js runs in the page (content script, world MAIN) and must also run inside Twitch's video player, which is a Web Worker created from a Blob. It wraps window.Worker and window.Blob to prepend its own code to the player worker: a second bundle (src/hook/hook-worker.js, without the page-only modules of src/hook/page-only/) that hook.js carries as a string. Nothing else is changed in Twitch's code.
- It fetches Twitch's own files (playlists and 10-second video segments from Twitch's CDN) to find the original, unmuted audio, and splices that audio into the muted segments (MPEG-TS packets, in JavaScript).
- gql.twitch.tv is called with Twitch's public web client id (the one twitch.tv itself uses) to list recent VODs of the channels the user adds to auto-save, and how much of each is muted, and to get the names and profile pictures of the channels shown in the menu (the pictures come from Twitch's static-cdn.jtvnw.net). With "Channels I follow" on, the list of followed channels is read from gql.twitch.tv in the twitch.tv page, with the user's login, like Twitch's own site. For subscriber-only VODs, the user's Twitch "auth-token" cookie is read in the twitch.tv page and sent only to gql.twitch.tv to get a playback token, exactly like Twitch's player.
- Auto-save, and the menu's saved-audio list when no Twitch tab is open, may open https://www.twitch.tv/robots.txt#vod-unmuter-work in a background tab (and close it when done), because Twitch only serves the original files to www.twitch.tv pages and saved audio is in twitch.tv's storage. The extension replaces that page's text with its own status page (what it's saving, progress, why the tab is open).
- Saved audio lives in twitch.tv's IndexedDB (so it survives removing the extension). The page script starts a small worker from a Blob (src/store-worker/store-worker.js, bundled into hook.js as a string) that owns that database and re-encodes saved audio to AAC with WebCodecs (in Firefox, which can't encode AAC, with the WebAssembly encoder above, which this worker starts as a worker of its own from aac-encoder.js), so neither the page nor Twitch's video player worker is slowed down by it. The page talks to it over a MessageChannel.
- Optional compatibility with the TwitchNoSub extension (subscriber-only VODs): if TwitchNoSub's page script holds the address of its own player patch (its global patch_url, or, in its versions from 2026, twitch.tv's localStorage key tns_internal_patch_url), auto-save loads that file, and only that file (an extension URL ending in src/patch_amazonworker.js), with importScripts in a small worker. It is code from another installed extension, never from the web. When that address is not an extension URL (TwitchNoSub 0.9.3 for Chrome imports its patch from jsDelivr), nothing is loaded: auto-save only tells the user to update TwitchNoSub.
- No remote code, no eval, no analytics. Data stays in the browser (see the privacy policy).
```

### Release notes for version 3.2.0

```
A new menu:
• New Auto-save tab: all your channels in one list, with search and filters. A card shows what is being saved and how far it is, or when the next check is.
• New Saved tab: search, sort and filter your saved VODs, and tick several to pin, export, delete or make them smaller at once.
• Channel names and pictures in both lists.
• The menu can also open as a full page, with more details and every setting explained.
• Faster: lists stay where you were while auto-save works.

New:
• Undo: saved audio deleted in the menu can be brought back for 30 seconds.
• Save any VOD, whatever its channel: paste its link in the Auto-save tab.
• Pause a channel, or choose how long its saved audio is kept.
• Recent activity: what auto-save saved, missed or failed to save, with "Try again".

Fixed:
• The Help tab's link to what the extension can and can't do.
```

### Release notes for version 3.1.1

```
New settings:
• Leave channels out of auto-save: with "Channels I follow" on, click ✕ next to a channel. "Left out" lists them, to take them again.
• Small files only: auto-save downloads much less, but misses sound that only big video files still have. "Everything" stays the default.
• Delete saved audio a day after you've watched the whole VOD (off by default). Pinned VODs are kept.
• Storage limits of 10, 20 and 50 GB.

Auto-save:
• Saves sooner after a stream. It no longer waits for the VOD to show its muted parts, since Twitch may delete their sound meanwhile.
• Watches channels longer when Twitch deletes their sound fast.
• Checks all your channels at the same time, and more older VODs per run.
• Tries again soon when Twitch doesn't answer.
• Fixed: a save interrupted by the computer sleeping could be cut off.
• The background tab shows more clearly what it's doing.

Also:
• Your settings can be restored after a reinstall.
• Fewer requests to Twitch while playing a VOD.
• Firefox: fixed a problem that kept some saved parts from being made smaller.
```

### Release notes for version 2.2.0

```
Auto-save:
• Downloads much less. It asks for the small audio-only file of a muted part first (about 250 KB) instead of the Source video file (up to about 10 MB). The sound is the same.
• VODs no longer wait for each other: every VOD is saved first, and made smaller afterwards.
• The most urgent VODs go first. How long Twitch keeps the sound depends on the channel, so auto-save starts with the channels that lose it fast.
• Fixed: one dead connection could block auto-save for up to an hour.

Saved audio:
• Opening a saved VOD no longer reads and compresses again the parts that are already as small as they can be.
• Firefox: auto-save's background tab can compress two muted stretches at once.
• Uses less memory when saving in Source quality and when making backup files.

Also:
• The extension now says that how long Twitch keeps the sound depends on the channel: from minutes to several weeks, not always "13 to 32 hours".
```

### Release notes for version 2.1.3

```
Auto-save:
• Saves the parts Twitch mutes later. Twitch can mute a VOD in several steps, sometimes hours apart, and auto-save stopped after the first one. It now saves the new parts too, also for VODs of the last 7 days it had already finished, when Twitch still has their sound.
• Newly muted parts no longer wait up to an hour when Twitch announces them before they show up in the VOD: auto-save looks again 2 minutes later.
```

### Release notes for version 2.1.2

```
Auto-save:
• Saving right after a stream ends works again with many channels. With 16 or more recent VODs (easy with "Channels I follow"), Twitch refused the request, and those VODs were saved later than they should.
```

### Release notes for version 2.1.1

```
Auto-save:
• Clearer background tab: each VOD being saved has its own progress bar, with its channel and stream date, and the page says how many VODs are left. A partly saved VOD now says so (and why, when the storage limit stopped it).
• Works again with TwitchNoSub's current version for subscriber-only VODs, and says when an installed TwitchNoSub is too old to be used, instead of asking to install it.
• The menu's status gives one short note for subscriber-only VODs, instead of one line per VOD.

Player:
• The panel's dots turn purple as soon as a part is saved, and the panel updates while saving.

Saved audio:
• Frees the space that version 1.x left in Twitch's storage. Audio saved with 2.0 or later is kept. Saves made with 1.x (and their parts in backup files) aren't read anymore.

Fixes:
• The menu's "Check now" button no longer wraps onto two lines.
```

### Release notes for version 2.1.0

```
Auto-save:
• Saves right after a stream ends. Twitch mutes a VOD a few minutes after the stream, and sometimes deletes the sound soon after: auto-save now notices within 2 minutes instead of 20.
• Also checks VODs up to a week old, since Twitch sometimes keeps the sound longer than a day.
• The background Twitch tab no longer stays open after it's done.
• Adding several channels at once no longer makes runs trip over each other.

Saving:
• Downloads much less: each part comes from the smallest quality that still has it (a VOD that needed 1.5 GB of downloads now needs a fraction of that).

Saved audio:
• Firefox now compresses saved audio too ("High" and "Small" quality: about 0.75 MB per muted minute instead of 1.1 to 2.4).
• Compressed audio no longer has a tiny gap between parts, or at the end of each muted stretch.

Fixes:
• Watching a live channel no longer adds a fake quality to the VOD's list.
```

### Release notes for version 2.0.0

```
Auto-save:
• "Channels I follow": auto-save every channel you follow on Twitch.
• Asks Twitch how much of each VOD is muted first, so the background Twitch tab opens only when there's something new to save. VODs already saved aren't checked again.
• Saves 2 VODs at a time, and slows down when Twitch is busy.
• The background Twitch tab now shows what it's doing, and closes by itself.
• Deleting saved audio lets auto-save save those VODs again.

Menu:
• The Saved tab opens instantly, without a Twitch tab.
• Firefox: an "Allow" button when the extension has no access to twitch.tv.

Saved audio:
• Compression runs in its own worker, never in Twitch's player.
• Saves from 1.x are kept and converted in place.
• Importing a backup from someone else no longer replaces your settings unless you ask.

Fixes:
• An ad during a VOD could hide the counter and seek bar colors.
• Lower memory use on long sessions with many VODs.
• Marathon VODs (over 26.5 hours) could stay muted past that point.
• A pasted VOD link no longer adds a channel called "videos".
```

### Privacy policy

Paste the content of `PRIVACY.md`, or link to it.
