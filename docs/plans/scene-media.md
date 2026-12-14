# Scene audio and video

**Step 1 in progress · 14 December 2026 · [Scenes](scenes.md) · [Screen mode](screen-mode.md) · [Roadmap items 20 and 21](../../ROADMAP.md#playing-together)**

**Available in this checkout.** [Test sound](../playing-at-the-table.md#test-screen-sound) plays eight synthetic pulses on one or all compatible blank screens. It works independently of a saved scene. Campaign audio import, saved tracks and video are still planned.

Each scene owns its soundtrack, effects and video. The GM prepares the mix once and chooses where it plays with the existing **Preview → Show** controls. A campaign supplies its own files. Once imported, every scene must work over the local network with the internet disconnected.

## A session at the Lantern Inn

| GM action                                                   | Screen 1                                          | Screen 2                                                  |
| ----------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| Show **The Lantern Inn** on **All screens**                 | Loop the fireplace video, music and crowd noise.  | Start the same video and mix in sync.                     |
| Stage **The Cellar** with **Next** and preview it privately | Keep playing the inn.                             | Keep playing the inn.                                     |
| Show **The Cellar** on Screen 2                             | Continue uninterrupted.                           | Fade into dripping water and show the cellar map.         |
| Pan the map and trigger **Door creak** on Screen 2          | Keep playing the inn.                             | Keep the water loop in position and play the effect once. |
| Show a cinematic on **All screens**                         | Start the clip and its soundtrack together.       | Join the same start, replacing the cellar.                |
| Blank Screen 1 halfway through                              | Clear the picture and stop its sound immediately. | Finish the clip and hold its last frame.                  |

## What belongs where

- **Campaign media library.** Keep one private original per media ID. Several scenes can reuse it. Prepare a separate playback copy for each distinct cut and selection of streams. Record exactly which copy the GM approved.
- **Saved scene.** Store track IDs, media references, mix defaults, effects, video layers and transitions in the scene's Markdown frontmatter. A duplicate gets fresh scene, layer and track IDs and keeps the same media references.
- **Live presentation.** The host keeps the selected pairings, playback position, active effects and temporary mixer changes in memory. A single **Show** to multiple screens shares a timeline. Separate Shows of the same saved scene can run independently. Never save TV numbers or device credentials in the scene.

**Follow scene** is the default for every track, including video sound. Selecting one screen sends the scene's sound there. **All screens** sends it to every display reviewed in Preview. A new or replacement TV starts blank. The GM can choose **Sound on one screen** in Preview while showing the picture everywhere. An excluded TV receives no audio bytes. Muting a TV only changes its volume.

## Review against the current implementation

- **Measure first.** The [picture poll](../../src-tauri/src/table/server/screen/delivery.rs) can wait four seconds. A poll's round trip includes that wait. Use a separate, immediate segment response to sample the host clock. Keep the control poll free to receive Blank during a transfer.
- **Separate picture and sound.** A painted picture says nothing about autoplay or whether the speaker is muted. Track playback on each pairing. The diagnostic starts on a confirmed blank display and keeps its original sound revision if a pending Show is cancelled. Blank or a successful replacement stops it. Step 3 needs a distinct playback ID so map redraws, live edits and turn order changes leave a track alone.
- **Keep media private.** The current [picture importer](../../src-tauri/src/storage/scenes/media.rs) loads originals and hashes them on list. Reusing it unchanged for music or video would load whole tracks during scene preparation. Stream new imports, keep metadata cheap to list and verify prepared copies in the sharing layer before any playback. The diagnostic only serves one fixed clip. Its checksum detects damaged test data and cannot approve a campaign asset.
- **Keep routing explicit.** A sound test requires every selected TV to be blank and capable. A blocked TV can join an active test after a local gesture. Replacing a TV, waiting out the test or losing contact requires another deliberate start. Decide on production codecs and any default delay only after the hardware checks below.

## Delivery steps

**First audio release · Steps 1–4.** Play one looping music or ambience track per scene on one or all selected screens. Include level, fade, pause, restart and emergency stop. Run the inn and cellar example with still images and one loop each.

**Follow-up releases · Steps 5–8.** Add the full mixer and soundboard, then cinematics and looping backgrounds. Evaluate YouTube import separately. The complete Lantern Inn walkthrough applies after step 7.

### 1. Test delivery, synchronisation and emergency stops on two devices

**Implemented for the sound check.** The [host](../../src-tauri/src/table/server/screen/sound_test.rs) schedules the selected pairings together 1.5 seconds ahead. It checks each request against that pairing and the current test. [Both receivers](../../src-tauri/web/screen-sound.js) use Media Source Extensions with a single segment request in flight, up to three segments ahead and removal of played data. The installed transport caps each response at 64 KiB. Blank interrupts the long poll. Hiding or leaving the screen, losing contact or reaching the original deadline stops local playback. Neither downloads nor playback reports extend the test.

The [fixture](../../src-tauri/web/click.mp3) is a locally generated 660 Hz sine pulse with a 120 ms raised-cosine envelope in a 960 ms mono MP3 segment (48 kHz, 96 kbps, 40 frames). Eight segments last 7.68 seconds. The receiver estimates the start from the midpoint of the first request and the host's remaining delay. The installed app accounts for the time spent reading the body after the headers arrive. This short diagnostic does not correct long-term drift.

**Exercise it locally.** Run `pnpm rust:test browser_display_walkthrough -- --ignored --nocapture` with a supported Chromium browser installed. The [walkthrough](../../tests/browser/screen-sound.mjs) uses a temporary campaign, the Rust host and two headless browsers on loopback. Browser events measure software timing only. Physical speaker separation still requires a recording.

**Windows loopback result, 14 December 2026.** In one run, the two Edge pages reported their first playing events within the same millisecond when rounded. Screen 2 paused and released its audio source 12 ms after the test harness requested Blank during a transfer. Screen 1 finished all eight pulses. In a separate test on Screen 2, a simulated autoplay refusal lasted beyond the initial buffer. Enabling sound skipped the missed segments and playback finished on the original timeline.

**Remaining acceptance work**

Start with prebuilt synthetic clips, a browser and the installed Android TV app on the same LAN. Use a click track, a video with visible timecodes and a file larger than the receiver's buffer. Disconnect the internet. Record the working codecs, bitrate, resolution, memory use and simultaneous track limits before choosing the playback formats.

Extend the existing [Media Source Extensions](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API) test to longer clips, repeated seeks and timecoded video. Measure memory on the [shared receiver](../../src-tauri/web/screen.js) and the [installed transport](../../src-tauri/src/table/receiver.rs). Keep credentials out of URLs, discard obsolete requests on seek and keep control polling independent of transfers. Mark unsupported combinations in Preview before introducing scene media.

Check actual decoding and audible playback on each device. Offer **Enable sound** during pairing if the receiver needs interaction. Report **Blocked**, **Buffering**, **Playing** and **Failed** separately from picture confirmation. See [browser playback behaviour](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play) and [Android WebView settings](<https://developer.android.com/reference/android/webkit/WebSettings#setMediaPlaybackRequiresUserGesture(boolean)>).

| Test                | Proposed acceptance criteria                                                                                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seek under load     | Seek near the end before the entire file has transferred. Memory stays bounded and an earlier response cannot move the playhead back.                                                                                                                                                                                  |
| Two audible outputs | Schedule a shared start using measured offsets from the host's monotonic clock. Record both speakers in the room. Compare clicks at start, after repeated seeks and loops, and after ten minutes. Test adjustable delay on the earlier output. Aim for at most 30 ms separation after calibration and listen for echo. |
| Connected Blank     | Wake the existing long poll on command. Aim for sound and picture to stop within 500 ms of Blank during transfer. Confirm clearing only after both have stopped.                                                                                                                                                       |
| Lost contact        | On detected loss or page hide, stop locally. If the host sleeps or crashes, stop by the original [15-second permission deadline](screen-mode.md#failure-and-recovery). Downloads and playback receipts cannot extend it. A brief Wi-Fi drop must also require deliberate resumption.                                   |

**Pass when** both devices can seek, stop and recover, and the test report includes measurements for both outputs. Repeat after a reload and fresh pairing. A blocked start must be visible to the GM. The timing targets are provisional. If the room still echoes, offer delay adjustment or a single sound output. Keep the selected routing until the GM changes it.

### 2. Import files and prepare approved playback copies offline

- Expand **Pictures** into **Media** with file selection, drag and drop and bulk import. Start with MP4 video, MP3 and WAV audio. Probe actual codecs and explain incompatible files. Test WebM, M4A, OGG and FLAC before advertising support.
- Extend [Rust media storage](../../src-tauri/src/storage/scenes/media.rs). Keep existing pictures in place and use the campaign's `assets/screen/` and `screen-media/` folders. Copy and hash large files incrementally. List metadata without reading every original into memory. Support progress, cancellation and cleanup after failure.
- Show duration, size, source, preview, approval, **Used in** and total storage. Detect duplicates, offer relinking and check references before deletion. Replacing bytes requires a fresh review. Keep private originals and records in [campaign backups](../your-files.md#backups-and-cloud-drives).

Prepare playback files on the host before Preview. Evaluate local FFmpeg and ffprobe packaging, licensing and device support here, independently of the downloader. Remove metadata and unused streams. Cut or re-encode where necessary to exclude out-of-range samples, frames and private pixels. Prepare a silent video copy for destinations excluded from the soundtrack. Keep generated files visible in the campaign folder and show their disk cost.

Bind each approval to the source digest, cut, selected streams and digest of the prepared output. Have the GM review that output. Verify the approved segments on delivery through [share.rs](../../src-tauri/src/table/share.rs). Keep conversion and full-file hashing outside the [five-second Show and four-second polling paths](../../src-tauri/src/table/server/screen.rs). Invalidate dependent approvals when the source or prepared bytes change.

**Pass when** duplicate imports offer reuse, cancellation leaves no usable partial file and moving or restoring the campaign preserves IDs. Reassemble the delivered segments and compare their digest with the approved output. Inspect test files for markers outside the trim, an excluded voice track and private metadata. None may reach the receiver.

### 3. Play one scene track on a chosen screen

Add **Audio** to the scene inspector. Start with one track, level, loop, fade in and out, and **Start on Show** or **Manual**. Keep track records separate from the 16 visual layers. Make **Prepare** silent until the GM explicitly auditions the mix locally. Label the preview output. **Next**, editing, undo, save and duplicate leave live playback alone.

Extend the [scene model](../../src/features/scenes/model.ts), [Rust validation](../../src-tauri/src/storage/scenes.rs) and [GM capability negotiation](../../src/lib/tauri.ts) together. Version media scenes, preserve unknown fields and prevent older editors from dropping media on save. Include authored audio in unsaved-change detection, undo, duplication, recovery, preview invalidation and deletion checks. Keep picture comparisons independent of mixer changes.

Extend [presentation approval](../../src-tauri/src/table/server/screen.rs) to cover the playback copy, range, exact pairing, routing and receiver capabilities. Recheck the campaign, presenting GM and media on Show, each segment request and permission renewal. Require fresh Preview and Show for a new source, a changed cut or an added destination. Block inaccessible tracks before Show. Leave broken references repairable in the private draft.

Give each Show a playback ID and an ordered command sequence. Store live playback separately from [live picture updates](../../src-tauri/src/table/server/screen/live_edit.rs). Process media commands even when the picture revision is unchanged. Ignore duplicate commands and late responses. Keep **Now playing** available across the GM workspace with the live scene, target, play, pause, restart, level and stop controls.

**Pass when** an audio-only edit prompts on leaving, undo restores the prior mix and two independent scenes appear under **Used in** for their shared file. Verify a map redraw cannot reverse a pause or stop. A player or unrelated TV must receive no media. Revoking an asset stops all affected uses, including pending playback.

### 4. Coordinate multiple screens and release basic audio

Bind each playback ID to the pairings approved for that Show. Address commands by playback ID, pairing and sequence. The [current group summary](../../src-tauri/src/table/server/screen/displays.rs) compares pictures. Two TVs showing the same picture can have different playheads. Replacing one TV's scene detaches only that pairing. Offer a test tone, per-screen volume, mute and delay calibration during setup. Keep those settings with the pairing.

The [current presenter](../../src-tauri/src/table/server/screen/live_edit.rs) clears the previous item immediately. Introduce a pending presentation alongside the current one. Use a coordinated cut for this release.

| Event                                             | Host and receiver behaviour                                                                                                                                                                                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preview                                           | Show the proposed routing and replacements privately. Send no future cues or media to TVs.                                                                                                                                                                           |
| Show accepted                                     | Allow the selected TVs to buffer the new media silently. Keep the previous picture and sound only while independently authorised. Return pending status within the existing Show timeout.                                                                            |
| All ready                                         | Recheck approval and [last-copy protection](scene-workflows.md#1a-protect-the-last-live-copy). Only confirmed paint of the same layout and authored mix counts as a spare. Schedule the switch on the host clock, then track paint and playback receipts separately. |
| Blocked, failed or still waiting after 10 seconds | Cancel the pending switch, discard its buffers and retain any still-authorised previous presentation. Identify the affected TV. Offer **Retry** after revalidation or a fresh Preview for a smaller audience.                                                        |
| Failure after the switch                          | Leave successful TVs playing. Stop the affected output. Let the GM explicitly retry at the group's current position after rechecking its approval. A new pairing needs a fresh Preview and Show.                                                                     |

Start the proposed 10-second readiness limit when the host accepts Show. It never extends display permission. If a pairing changes or the last spare copy disappears before the switch, cancel the group change and repeat Preview. While playing, compare progress against the host timeline and correct drift. On loss of permission, disconnect or page hide, discard affected playback and pending work. Reconnecting never starts sound automatically.

**Who controls playback.** Authorised desktop and remote GMs can see and adjust the live presentation. Recheck the presenter and acting GM for playback changes. Make takeover explicit and reject commands from an earlier controller after takeover. **Stop live** ends editing and leaves playback running.

**Emergency controls.** Any authorised GM can interrupt a pending switch, including from a modal. **Stop all audio** silences every output and cancels pending sounds, loops and fades while leaving visuals in place. **Blank** clears picture and sound for the chosen TV. **Blank all** clears every presentation. Keep **Clear unconfirmed** until both have stopped or report **Expired** if permission lapses without confirmation.

**Pass when** two separate Shows of the inn stay independent. Repeat as one group, change Screen 2 to the cellar and pair a third TV. Screen 1 keeps its position and the third stays blank. Test a stalled receiver, loss of the last spare copy, presenter revocation, a stale command for a reused screen number and Blank during buffering. Repeat the step 1 timing tests.

### 5. Add the full mixer, soundboard and crossfades

| Control       | Behaviour                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tracks        | Layer music, ambience, effects and dialogue. Add pan, mute, solo, individual fades and group and master levels. Narrow a track to selected outputs in Preview. |
| Timing        | Set delays, trims and loop regions. Seek within approved ranges and choose whether matching music continues or restarts.                                       |
| Soundboard    | Trigger named effects with buttons or shortcuts. Choose restart or overlap. Play each deliberate trigger once, even after command retries.                     |
| Live controls | Add **Duck music**, individual fades and the soundboard to **Now playing** while the GM prepares another scene or runs an encounter.                           |

Crossfade only after the incoming presentation is ready and while both sources have valid approval. Stop an expired or revoked source immediately. **Stop all audio** cancels both sides of a fade, delayed effects and pending starts, including video sound. Require a deliberate new play command to resume.

**Save mix as defaults** names the live scene and checks its ID, track IDs and base revision against the draft and disk. Apply only chosen mix defaults as an undoable draft edit. Preserve the normal save and conflict checks. If another scene is staged, preserve its edits and offer to return to the live scene or save a separate copy. Keep TV routing, delay calibration, solo, ducking, playback position and active effects out of saved defaults.

**Pass when** saving the inn's mix with the cellar staged leaves the cellar untouched. Repeat after another GM changes the inn on disk. Check that a pending redraw preserves mute and seek. Race **Stop all audio** against a redraw, delayed effect and crossfade. No late event may restore sound.

### 6. Add full-screen video scenes

Offer **New scene → Video** with one full-canvas clip. Give the GM a private timeline, poster selection, fit or fill, trim, playback speed, loop, pause, seek and restart. At the end, hold the final frame, restore the poster or blank the presentation. Keep the embedded soundtrack on its own mixer channel linked to video timing.

Check capabilities in Preview. For an unsupported or reduced-motion display, offer an explicitly reviewed still poster where supported, or let the GM change the selection. Make any change to audio explicit. Keep the existing text-only handout rules.

**Pass when** both screens can play, pause and seek a cinematic together. Send sound to Screen 1 only and inspect Screen 2's copy for any audio stream. Repeat with both audible, then mute Screen 2 and verify it can unmute in sync. Test all end behaviours, a silent clip, interrupted buffering, Blank during a seek and **Stop all audio** while the film continues.

### 7. Add looping video behind scene layers

Reuse the video controls for **Add item → Video**. Start with one looping background per scene. Support position, resize, fit, crop, lock, hide and placement behind portraits, captions, maps and turn order. Hiding the video stops its associated sound. Independent scene tracks keep playing.

The [current renderer](../../src-tauri/src/table/share/scene/raster.rs) flattens the scene into an opaque PNG. Add a host-rendered transparent overlay for approved static content. Use one canvas transform for video and overlay, including letterboxing and resize. Only send a background that is safe to view independently of the overlay. Keep fog, hidden layers and private content on the host.

**Pass when** reference marks on the video and overlay stay aligned at 720p, 1080p and portrait sizes after a resize, crop or map pan. Compare dropped frames and audio interruptions on Android TV with and without rapid portrait, fog and turn-order updates. Verify uninterrupted looping and inspect both layers independently for hidden content. If the device cannot keep up, offer the reviewed poster in Preview.

### 8. Evaluate optional YouTube import

Use the local importer for creator-provided files and the GM's own [YouTube Studio exports](https://support.google.com/youtube/answer/56100?hl=en-GB). Keep online downloads a separate decision. Document the permitted use under [YouTube's terms](https://www.youtube.com/static?gl=GB&template=terms) for automated access, download and reuse. The [project network rule](../../AGENTS.md#rules) currently allows the LAN table and opt-in AI. Enable URL import only once the permissions and a narrow exception for an explicit desktop GM import are in place.

For permitted downloads, evaluate [yt-dlp](https://github.com/yt-dlp/yt-dlp) behind the Rust importer. Check packaging, runtime dependencies, redistribution terms and updates. Offer **Paste URL → Video with audio / Silent video / Audio only → Quality → Import**. Show progress, cancellation and useful failures. Pass the file through step 2 for offline preparation and approval.

**Pass when** an authorised import plays with the internet disconnected, failed or cancelled downloads leave no library entry and no online request occurs during campaign open, preview, Show or reconnect. Local import must remain usable if the downloader is unavailable.

## Release checks

Run the [project checks](../../AGENTS.md#checks) and `pnpm test:scenes` for implementation changes. Extend storage, controller, receiver and Rust loopback tests at each step. Use synthetic clips with visible timecodes and audible markers to measure synchronisation. Exercise one, two and eight simulated displays, including a slow receiver.

Repeat the [physical display checks](screen-mode.md#delivery-and-acceptance) with a browser and installed Android TV. Record device models, formats, startup delay, drift, memory and behaviour on Wi-Fi loss. Test a remote GM, an older receiver, a changed file during playback and emergency Blank during a transition. Update the guide and roadmap as each capability ships.
