# Privacy policy: Twitch VOD Unmuter

*Last updated: December 25, 2026*

Twitch VOD Unmuter is a browser extension that restores the sound in muted
parts of Twitch VODs. This policy explains what data it handles. In short:
**everything stays in your browser. The extension has no server, sends
nothing to its developer or to anyone other than Twitch, and contains no
analytics, ads or tracking.**

## What the extension handles, and why

| Data | Why | Where it goes |
|---|---|---|
| **Twitch video files** of the VODs you open (playlists and 10-second video segments) | To find and play the original, unmuted audio | Downloaded from Twitch's servers, like the Twitch player does |
| **Saved audio** of muted parts | So a VOD stays unmuted after Twitch deletes the originals (from minutes to several weeks after the stream, depending on the channel) | Stored only in your browser, in twitch.tv's local storage (IndexedDB). Never uploaded. Kept if the extension is removed (so a reinstall finds it); deleted with twitch.tv's site data |
| **List of deleted Twitch files** (VOD folder name and the numbers of segments Twitch no longer has) | So opening the same VOD again doesn't re-check files that can't come back | Stored only in your browser, in twitch.tv's local storage (IndexedDB). Never uploaded. Removed after 90 days |
| **Where you are in a VOD** (furthest position reached), only with *Parts ahead of me* | So parts behind it aren't saved again | Stored only in your browser, with that VOD's saved audio (IndexedDB). Never uploaded. Deleted with it |
| **Which stretches of recent VODs you played** (VOD number, its length and times), only with auto-save or *Delete after I've watched it* on | So auto-save doesn't save a VOD you already watched whole, and, if you choose so, its saved audio is deleted | Your browser's extension storage, on this device only. Never uploaded. Removed 14 days after you last played that VOD, or with the extension |
| **VODs whose saved audio you deleted** (VOD numbers) | So auto-save doesn't save them again | Your browser's extension storage, on this device only. Never uploaded. Removed after 61 days, or with the extension |
| **Backup files** of saved audio | Only when you click *Download backup*, to keep a copy or move it to another browser | Saved by your browser to your downloads folder. The extension never uploads them; importing reads the file you pick, locally |
| **Your Twitch login token** (the `auth-token` cookie Twitch sets when you log in) | Only for auto-save: to ask Twitch for access to a subscriber-only VOD, exactly as the Twitch player does, and, if you turn on *Channels I follow*, to read the list of channels you follow | Read inside the twitch.tv page and sent only to Twitch (`gql.twitch.tv`). Never stored or sent anywhere else |
| **Your settings**, **auto-save channel list**, **channels left out of it**, and each channel's own options (paused, how long its audio is kept) | To remember your choices | Your browser's extension storage. If you use your browser's sync feature, your browser syncs them to your own account |
| **Copy of your settings and channel lists** | So they can be restored after a reinstall | Stored only in your browser, in twitch.tv's local storage, like saved audio (Twitch's pages could read it). Never uploaded. Kept if the extension is removed; deleted with twitch.tv's site data |
| **Channels you follow** (only with *Channels I follow* on) | To auto-save them | Your browser's extension storage, on this device only. Re-read every 6 hours; deleted with the extension |
| **List of saved VODs** (channel, title, date, parts and size: no audio) | So the extension's menu can show your saved audio without opening a Twitch tab | Your browser's extension storage, on this device only. Refreshed by Twitch pages when saved audio changes; deleted with the extension (the audio itself stays in twitch.tv's storage) |
| **Names and picture addresses of the channels you have saved VODs of** | To show them in the extension's menu | Your browser's extension storage, on this device only. Asked for again after 7 days, removed when no VOD of the channel is saved anymore; deleted with the extension |
| **Auto-save status** (each channel's name and picture address, which recent VODs were checked, how much was saved, and whether Twitch still had each channel's sound) | To show the status in the extension's menu, and to save first the channels whose sound Twitch deletes fast | Your browser's extension storage, on this device only. A channel's entries are deleted when you remove it |
| **Recent auto-save activity** (the last 200 results: VOD number, title, channel, time, how much was saved, or the error) | To show what auto-save did in the extension's menu | Your browser's extension storage, on this device only. Never uploaded. The oldest are removed past 200; deleted with the extension |
| **Saved audio you just deleted** (which VODs) | So you can undo it for 30 seconds | Your browser's extension storage, on this device only. Removed once the audio is deleted, or the deletion undone |
| **Diagnostic report** | Only when you click *Copy report*: version, browser, settings, the VOD's result and recent log lines, to paste in a bug report | Copied to your clipboard. Nothing is sent: you decide where to paste it. It contains no login token and no browsing history |
| **Notifications** (optional, off by default) | To tell you when auto-save saved a VOD, or couldn't | Shown by your browser. Nothing is sent |

## What the extension does not do

- It does not collect, sell, share or transfer any data to the developer or
  to third parties.
- It does not track your browsing. It only runs on twitch.tv.
- It does not use cookies of its own, analytics, advertising or fingerprinting.
- It does not use data for any purpose other than restoring and saving VOD
  audio.

## Network requests

The extension only contacts Twitch:

- `www.twitch.tv`, `m.twitch.tv`, `player.twitch.tv`: the Twitch pages it runs
  on.
- `usher.ttvnw.net` and Twitch's video servers (CloudFront): VOD playlists and
  video segments.
- `gql.twitch.tv`: Twitch's API, to list recent VODs of the channels you add
  to auto-save and how much of each is muted, and where (also while one of
  them is live and for 3 to 12 hours after), to get access to a VOD, and (if
  you turn it on) to read the channels you follow.
- `static-cdn.jtvnw.net`: Twitch's images, to show the profile pictures of your
  auto-save channels, and of those you have saved VODs of, in the extension's
  menu.

## Deleting your data

- **Saved audio:** use *Delete* or *Delete all* in the extension's menu
  (it is deleted 30 seconds later, unless you undo it), or clear twitch.tv's site data in your browser. Saved audio is also deleted
  automatically after the period you choose (60 days by default) and when the
  storage limit is reached.
- **List of deleted Twitch files:** removed automatically after 90 days, or
  by clearing twitch.tv's site data.
- **Backup files:** they are ordinary files in your downloads; delete them
  like any other file.
- **Position in a VOD:** deleted with that VOD's saved audio.
- **Everything:** uninstall the extension and clear twitch.tv's site data.

## Contact

Questions or concerns: open an issue at
<https://github.com/noahbds/vod-unmuter-extension/issues>.

## Changes

If this policy changes, the new version will be published at this address
with a new date.
