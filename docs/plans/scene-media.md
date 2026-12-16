# Scene audio and video

**Local implementation complete · Physical acceptance pending · 15 December 2026 · [Scenes](scenes.md) · [Screen mode](screen-mode.md) · [Roadmap items 20 and 21](../../ROADMAP.md#playing-together)**

**Available in this checkout.** Start in [Scenes → Media](../playing-at-the-table.md#import-and-preview-media). Preparing new copies needs a local FFmpeg with libx264 and AAC. Set `CAMPAIGN_FORGE_FFMPEG` to its absolute path or put it on PATH. No executable is bundled or downloaded. [Approved playback](../playing-at-the-table.md#prepare-a-playback-copy) uses only the campaign files and LAN.

| Step                   | Implementation and verification                                                                                                                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Device test         | The GM reported a successful sound test. A Windows loopback run exercised two browser receivers. Physical speaker timing and Android TV remain open.                                                                                                            |
| 2. Offline preparation | [Rust preparation](../../src-tauri/src/storage/scenes/clips/encode.rs) produces separate silent H.264 and AAC files and a first-frame JPEG. [Approval and delivery](../../src-tauri/src/storage/scenes/clips/prepared.rs) bind the cut and check each fragment. |
| 3. Scene soundtracks   | [Version 3](../../src-tauri/src/storage/scenes/mix.rs) preserves tracks and mix defaults, including [simultaneous or sequential audio](../playing-at-the-table.md#build-a-soundtrack). Local audition and screens follow the saved order and optional repeat.   |
| 4. Coordination        | [Group readiness](../../src-tauri/src/table/server/screen/playback/transition.rs), calibration, pause, seek, takeover and emergency controls are implemented. The tests include eight simulated displays, a blocked TV and independent Shows.                   |
| 5. Mixing              | [Now playing](../../src/features/table/NowPlaying.tsx) handles live levels, channel groups, pan, mute, solo, ducking, fades, named cues and shortcuts. [Save mix as defaults](../../src/features/scenes/SaveMix.tsx) checks the staged scene and disk revision. |
| 6–7. Video             | [Playback](../../src-tauri/web/screen-playback.js) supports simultaneous videos behind a transparent foreground. The still alternative layers the first frames of all visible cuts and omits their soundtracks.                                                 |
| 8. YouTube import      | [Desktop importer](scene-media-import.md). A GM can explicitly import a permitted video as an offline private clip. Live service verification remains open.                                                                                                     |

**Windows verification, 14 December 2026.** The [two-browser test](../../tests/browser/media-displays.mjs) paired two Edge pages to a Rust host using a temporary campaign with external browser requests blocked. Both decoded H.264. Only Screen 1 requested and played AAC. A live map redraw preserved playback through the change. Both screens replaced one film with another without hiding the video layer. After **Stop all audio**, pause, play and restart stayed silent until **Resume audio**. The test also exercised seek, Blank and the first-frame-only restriction on live editing. The [receiver test](../../tests/browser/screen-playback.mjs) checked fitted and cropped video against a transparent foreground at 1280×720, 1920×1080 and 600×900 within 2.5 CSS pixels, plus hold, poster and blank endings.

Each scene owns its soundtrack, effects and video. The GM prepares the mix once and chooses where it plays with the existing **Preview → Show** controls. A campaign supplies its own files. Once imported, every scene must work over the local network with the internet disconnected.

**Multiple videos.** Version 3 stores videos in track order, with later videos above earlier ones. Each has its own rectangle, fit, speed, end behaviour and optional soundtrack. A hidden video uses a track slot but sends neither picture nor sound. Editors advertise `multiVideo` before opening layouts with multiple videos. Moving playback requires every selected screen to support multiple videos and each visible clip's codec. This capability describes the player software. Hardware limits still need testing on physical TVs.

### Independent audio groups

[Scene version 4](../playing-at-the-table.md#independent-audio-groups) adds named playlists, simultaneous tracks and cue buttons under the existing 16-track limit. Only opting into groups upgrades a layout. Each audio track refers to its group by ID. Video sound stays attached to its picture. Editors and receivers advertise `audioGroups` support separately.

The [host scheduler](../../src-tauri/src/table/server/screen/playback/groups.rs) assigns playlist slots before speaker routing. Muted and unrouted recordings keep their slots. Local playheads let the GM skip or pause music without disturbing a movie or active cue. Shuffle and varied pauses use one sequence for all speakers. The [receiver](../../src-tauri/web/screen-playback.js) lowers music only where a cue is audible. Group names, encounter data and recording paths stay off the public playback manifest.

The [host tests](../../src-tauri/src/table/server/live/tests/screens/playback/groups.rs) cover speaker routing, scene transitions and public turn changes. The [browser walkthrough](../../tests/browser/screen-playback.mjs) exercises real decoders for simultaneous music, dialogue, looping ambience and video. Physical TV and speaker checks remain open.

## A session at the Lantern Inn

| GM action                                                       | Screen 1                                          | Screen 2                                                  |
| --------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| Show **The Lantern Inn** on **All screens**                     | Loop the fireplace video, music and crowd noise.  | Start the same video and mix in sync.                     |
| Open **The Cellar** with **Open next** and preview it privately | Keep playing the inn.                             | Keep playing the inn.                                     |
| Show **The Cellar** on Screen 2                                 | Continue uninterrupted.                           | Fade into dripping water and show the cellar map.         |
| Pan the map and trigger **Door creak** on Screen 2              | Keep playing the inn.                             | Keep the water loop in position and play the effect once. |
| Show a cinematic on **All screens**                             | Start the clip and its soundtrack together.       | Join the same start, replacing the cellar.                |
| Blank Screen 1 halfway through                                  | Clear the picture and stop its sound immediately. | Finish the clip and hold its last frame.                  |

## What belongs where

- **Campaign media library.** Keep one private original per media ID. Several scenes can reuse it. **Prepare for scenes** creates a playback copy for the chosen cut and streams. Record exactly which files passed the checks.
- **Saved scene.** Store track IDs, media references, mix defaults, effects, video layers and transitions in the scene's Markdown frontmatter. A duplicate gets fresh scene, layer and track IDs and keeps the same media references.
- **Live presentation.** The host keeps the selected pairings, playback position, active effects and temporary mixer changes in memory. A single **Show** to multiple screens shares a timeline. Separate Shows of the same saved scene can run independently. Never save TV numbers or device credentials in the scene.

**Follow scene** is the default for every track, including video sound. One compatible screen using these defaults goes straight to private preview, where **Playback settings** can change the route. Multiple screens or incompatible settings open **Playback destinations** first. The GM can choose **Sound on one screen** while showing the picture everywhere. An excluded TV receives no audio bytes. Muting a TV only changes its volume. A new or replacement TV starts blank.

## Review against the current implementation

- **Measure first.** The [picture poll](../../src-tauri/src/table/server/screen/delivery.rs) can wait four seconds. A poll's round trip includes that wait. Use a separate, immediate segment response to sample the host clock. Keep the control poll free to receive Blank during a transfer.
- **Separate picture and sound.** A painted picture says nothing about autoplay or speaker volume. Each pairing reports its own playback state. The diagnostic starts on a confirmed blank display and retains its original sound revision if a pending Show is cancelled. Blank or a successful replacement stops it. The scene playback ID survives picture redraws.
- **Keep media private.** [Picture approvals](../../src-tauri/src/storage/scenes/media.rs) check the original bytes. The [clip importer](../../src-tauri/src/storage/scenes/clips/desktop.rs) hashes each private original as it is written. Approval verifies the original and prepared files. Playback checks revisions, paths and file stamps and verifies the digest of every delivered fragment. A source replaced externally with the same size and timestamp can require fresh full verification. No original is served to the TV.
- **Keep routing explicit.** A sound test requires every selected TV to be blank and capable. A blocked TV can join an active test after a local gesture. Replacing a TV, waiting out the test or losing contact requires another deliberate start. Decide on production codecs and any default delay only after the hardware checks below.

## Delivery steps

**First audio release · Steps 1–4.** Play one looping music or ambience track per scene on one or all selected screens. Include level, fade, pause, restart and emergency stop. Run the inn and cellar example with still images and one loop each.

**Follow-up releases · Steps 5–8.** Add the full mixer and soundboard, then cinematics and looping backgrounds. Evaluate YouTube import separately. The complete Lantern Inn walkthrough applies after step 7.

### 1. Test delivery, synchronisation and emergency stops on two devices

**Implemented for the sound check.** The [host](../../src-tauri/src/table/server/screen/sound_test.rs) schedules the selected pairings together 1.5 seconds ahead. It checks each request against that pairing and the current test. [Both receivers](../../src-tauri/web/screen-sound.js) use Media Source Extensions with a single segment request in flight, up to three segments ahead and removal of played data. The installed transport caps each response at 64 KiB. Blank interrupts the long poll. Hiding or leaving the screen, losing contact or reaching the original deadline stops local playback. Neither downloads nor playback reports extend the test.

The [fixture](../../src-tauri/web/click.mp3) is a locally generated 660 Hz sine pulse with a 120 ms raised-cosine envelope in a 960 ms mono MP3 segment (48 kHz, 96 kbps, 40 frames). Eight segments last 7.68 seconds. The receiver estimates the start from the midpoint of the first request and the host's remaining delay. The installed app accounts for the time spent reading the body after the headers arrive. This short diagnostic does not correct long-term drift.

**Exercise it locally.** Run `pnpm rust:test browser_display_walkthrough -- --ignored --nocapture` with a supported Chromium browser installed. The [walkthrough](../../tests/browser/screen-sound.mjs) uses a temporary campaign, the Rust host and two headless browsers on loopback. Browser events measure software timing only. Physical speaker separation still requires a recording.

**Windows loopback results, 14 December 2026.** The two Edge pages reported their first playing events within the same millisecond when rounded. During a transfer, Screen 2 paused and released its audio source 12 ms after the first Blank request and 9 ms in the final repeat. Screen 1 finished all eight pulses. In a separate test on Screen 2, a simulated autoplay refusal lasted beyond the initial buffer. Enabling sound skipped the missed segments and playback finished on the original timeline. These measurements exclude physical speaker output.

**Remaining acceptance work**

Start with prebuilt synthetic clips, a browser and the installed Android TV app on the same LAN. Use a click track, a video with visible timecodes and a file larger than the receiver's buffer. Disconnect the internet. Record the working codecs, bitrate, resolution, memory use and simultaneous track limits before choosing the playback formats.

Extend the existing [Media Source Extensions](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API) test to longer clips, repeated seeks and timecoded video. Measure memory on the [shared receiver](../../src-tauri/web/screen.js) and the [installed transport](../../src-tauri/src/table/receiver.rs). Keep credentials out of URLs, discard obsolete requests on seek and keep control polling independent of transfers. Mark unsupported combinations in Preview before introducing scene media.

Check actual decoding and audible playback on each device. Offer **Enable sound** during pairing if the receiver needs interaction. Report **Blocked**, **Buffering**, **Playing** and **Failed** separately from picture confirmation. See [browser playback behaviour](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play) and [Android WebView settings](<https://developer.android.com/reference/android/webkit/WebSettings#setMediaPlaybackRequiresUserGesture(boolean)>).

| Test                | Proposed acceptance criteria                                                                                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seek under load     | Seek near the end before the entire file has transferred. Memory stays bounded and an earlier response cannot move the playhead back.                                                                                                                                                                                  |
| Two audible outputs | Schedule a shared start using measured offsets from the host's monotonic clock. Record both speakers in the room. Compare clicks at start, after repeated seeks and loops, and after ten minutes. Test adjustable delay on the earlier output. Aim for at most 30 ms separation after calibration and listen for echo. |
| Connected Blank     | Wake the existing long poll on command. Aim for sound and picture to stop within 500 ms of Blank during transfer. Confirm clearing only after both have stopped.                                                                                                                                                       |
| Lost contact        | On detected loss, page exit or freeze, stop locally. If the host sleeps or crashes, stop by the original [15-second permission deadline](screen-mode.md#failure-and-recovery). Downloads and playback receipts cannot extend it. A brief Wi-Fi drop must also require deliberate resumption.                           |

**Pass when** both devices can seek, stop and recover, and the test report includes measurements for both outputs. Repeat after a reload and fresh pairing. A blocked start must be visible to the GM. The timing targets are provisional. If the room still echoes, offer delay adjustment or a single sound output. Keep the selected routing until the GM changes it.

### 2. Import files and prepare approved playback copies offline

**Implemented on the campaign computer**

- The [Media library](../../src/features/scenes/MediaLibrary.tsx) accepts multiple files by picker or drop. [Codec inspection](../../src-tauri/src/storage/scenes/probe.rs) checks MP3, integer PCM WAV and H.264 MP4 with optional AAC. A valid container does not guarantee playback on every device. MP3 duration can be an estimate.
- [Background media jobs](../../src/features/scenes/media-jobs.ts) report progress and support cancellation during import and playback preparation. Closing Media or leaving Scenes keeps the job running in the open campaign. Imports reuse matching originals and clean up cancelled copies. The GM can inspect file size, duration, source, storage and references. A [local WebView preview](../../src-tauri/src/scene_media.rs) reads up to 512 KiB per request. Only approved copies are eligible for scene playback.
- Private version 2 clip records sit alongside existing picture records. An exact copy can restore a missing original under its existing ID. [Campaign backups](../your-files.md#backups-and-cloud-drives) include finished records and originals. See the [storage checks](../../src-tauri/src/storage/scenes/tests/clips.rs), [backup test](../../src-tauri/src/storage/backup.rs) and [browser workflow](../../tests/browser/scene-media.mjs).

**Windows preview check, 14 December 2026.** A hidden, muted WebView2 window loaded a synthetic two-minute MP3 through the desktop protocol and sought to 85 seconds. Run `pnpm rust:test native_clip_preview -- --ignored --nocapture` to repeat this with a temporary campaign. This checks seeking independently of audible output and TV delivery.

**Remaining platform checks.** Verify audible playback and video on each desktop platform. Test WebM, M4A, OGG and FLAC before advertising support.

Prepare playback files on the host before Preview. Evaluate local FFmpeg and ffprobe packaging, licensing and device support here, independently of the downloader. Remove metadata and unused streams. Cut or re-encode where necessary to exclude out-of-range samples, frames and private pixels. Prepare a silent video copy for destinations excluded from the soundtrack. Keep generated files visible in the campaign folder and show their disk cost.

For late video cuts, FFmpeg seeks close to the selected start and trims on the original timeline. Audio still decodes from the beginning because seeking can change the decoded samples.

The [long-video performance plan](scene-media-performance.md) covers faster preview of existing copies, playback timing, conversion and the privacy decision required before reusing compressed streams.

On successful preparation, bind approval to the source digest, cut, selected streams and digest of the prepared output. **Preview copy** is optional. An older private or revoked copy stays unavailable until the GM chooses **Enable for scenes** and the files pass verification. Verify each segment on delivery through [share.rs](../../src-tauri/src/table/share.rs). Keep conversion and full-file hashing outside the [five-second Show and four-second polling paths](../../src-tauri/src/table/server/screen.rs). Invalidate dependent approvals when the source or prepared bytes change.

**Pass when** duplicate imports offer reuse, cancellation leaves no usable partial file and moving or restoring the campaign preserves IDs. Add a new copy to a scene without first playing it locally. Revoke it and verify that reopening the library leaves it revoked. Reassemble the delivered segments and compare their digest with the approved output. Inspect test files for markers outside the trim, an excluded voice track and private metadata. None may reach the receiver.

### 3. Play one scene track on a chosen screen

Use **Scenes → Audio** to add tracks and set level, loop, fade in and out, and **Start on Show** or **Manual**. Keep track records separate from the 16 visual layers. Keep the editor silent until the GM explicitly auditions the mix locally. Label the preview output. **Open next**, editing, undo, save and duplicate leave live playback alone.

Extend the [scene model](../../src/features/scenes/model.ts), [Rust validation](../../src-tauri/src/storage/scenes.rs) and [GM capability negotiation](../../src/lib/tauri.ts) together. Version media scenes, preserve unknown fields and prevent older editors from dropping media on save. Include authored audio in unsaved-change detection, undo, duplication, recovery, preview invalidation and deletion checks. Keep picture comparisons independent of mixer changes.

Extend [presentation approval](../../src-tauri/src/table/server/screen.rs) to cover the playback copy, range, exact pairing, routing and receiver capabilities. Recheck the campaign, presenting GM and media on Show, each segment request and permission renewal. Require fresh Preview and Show for a new source, a changed cut or an added destination. Block inaccessible tracks before Show. Leave broken references repairable in the private draft.

Give each Show a playback ID and an ordered command sequence. Store live playback separately from [live picture updates](../../src-tauri/src/table/server/screen/live_edit.rs). Process media commands even when the picture revision is unchanged. Ignore duplicate commands and late responses. Keep **Now playing** available across the GM workspace with the live scene, target, play, pause, restart, level and stop controls.

**Pass when** an audio-only edit prompts on leaving, undo restores the prior mix and two independent scenes appear under **Used in** for their shared file. Verify a map redraw cannot reverse a pause or stop. A player or unrelated TV must receive no media. Revoking an asset stops all affected uses, including pending playback.

### 4. Coordinate multiple screens and release basic audio

Bind each playback ID to the pairings approved for that Show. Address commands by playback ID, pairing and sequence. The [current group summary](../../src-tauri/src/table/server/screen/displays.rs) compares pictures. Two TVs showing the same picture can have different playheads. Replacing one TV's scene detaches only that pairing. Offer a test tone in **Manage screens**. Keep per-screen level, mute and delay with the pairing in **Now playing**, including before playback starts.

The [presenter](../../src-tauri/src/table/server/screen/live_edit.rs) can replace a picture immediately. Media Shows stage a separate pending presentation before switching.

| Event                                             | Host and receiver behaviour                                                                                                                                                                                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preview                                           | Show the proposed routing and replacements privately. Send no future cues or media to TVs.                                                                                                                                                                           |
| Show accepted                                     | Allow the selected TVs to buffer the new media silently. Keep the previous picture and sound only while independently authorised. Return pending status within the existing Show timeout.                                                                            |
| All ready                                         | Recheck approval and [last-copy protection](scene-workflows.md#1a-protect-the-last-live-copy). Only confirmed paint of the same layout and authored mix counts as a spare. Schedule the switch on the host clock, then track paint and playback receipts separately. |
| Blocked, failed or still waiting after 10 seconds | Cancel the pending switch, discard its buffers and retain any still-authorised previous presentation. Identify the affected TV. Offer **Retry** after revalidation or a fresh Preview for a smaller audience.                                                        |
| Failure after the switch                          | Leave successful TVs playing. Stop the affected output. Let the GM explicitly retry at the group's current position after rechecking its approval. A new pairing needs a fresh Preview and Show.                                                                     |

Start the proposed 10-second readiness limit when the host accepts Show. It never extends display permission. If a pairing changes or the last spare copy disappears before the switch, cancel the group change and repeat Preview. While playing, compare progress against the host timeline and correct drift. A [background screen](screen-mode.md#failure-and-recovery) keeps its current players while the host continues to approve playback. On loss of permission, disconnect, page exit or freeze, discard affected playback and pending work. Reconnecting never starts sound automatically.

**Who controls playback.** Authorised desktop and remote GMs can see and adjust the live presentation. Recheck the presenter and acting GM for playback changes. Make takeover explicit and reject commands from an earlier controller after takeover. **Stop live** ends editing and leaves playback running.

**Emergency controls.** Any authorised GM can interrupt a pending switch, including from a modal. **Stop all audio** silences every output and cancels pending sounds, loops and fades while leaving visuals in place. **Blank** clears picture and sound for the chosen TV. **Blank all** clears every presentation. Keep **Clear unconfirmed** until both have stopped or report **Expired** if permission lapses without confirmation.

**Pass when** two separate Shows of the inn stay independent. Repeat as one group, change Screen 2 to the cellar and pair a third TV. Screen 1 keeps its position and the third stays blank. Test a stalled receiver, loss of the last spare copy, presenter revocation, a stale command for a reused screen number and Blank during buffering. Repeat the step 1 timing tests.

### 5. Add the full mixer, soundboard and crossfades

| Control       | Behaviour                                                                                                                                                                          |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tracks        | Set scene volume, track levels and mutes in **Scenes → Audio**. Keep live volume, track mixing and group levels in **Now playing**. Narrow a track to selected outputs in Preview. |
| Timing        | Set delays, trims and loop regions. Seek within approved ranges and continue matching music when all routed speakers agree on its position. Otherwise restart it together.         |
| Soundboard    | Trigger named effects with buttons or shortcuts. Choose restart or overlap. Play each deliberate trigger once, even after command retries.                                         |
| Live controls | Add **Duck music**, individual fades and the soundboard to **Now playing** while the GM prepares another scene or runs an encounter.                                               |

Crossfade only after the incoming presentation is ready and while both sources have valid approval. Stop an expired or revoked source immediately. **Stop all audio** cancels both sides of a fade, delayed effects and pending starts, including video sound. For a video, **Play** and **Restart** keep the soundtrack silent until **Resume audio**. For an audio-only mix, **Play** resumes sound.

**Save mix as defaults** names the live scene and checks its ID, track IDs and base revision against the draft and disk. Apply only chosen mix defaults as an undoable draft edit. Preserve the normal save and conflict checks. If another scene is staged, preserve its edits and offer to return to the live scene or save a separate copy. Keep TV routing, delay calibration, solo, ducking, playback position and active effects out of saved defaults.

**Pass when** saving the inn's mix with the cellar staged leaves the cellar untouched. Repeat after another GM changes the inn on disk. Check that a pending redraw preserves mute and seek. Race **Stop all audio** against a redraw, delayed effect and crossfade. No late event may restore sound.

### 6. Add full-screen video scenes

Offer **New scene → Video** with one full-canvas clip. Give the GM a private timeline, poster selection, fit or fill, trim, playback speed, loop, pause, seek and restart. At the end, hold the final frame, restore the poster or blank the presentation. Keep the embedded soundtrack on its own mixer channel linked to video timing.

Check capabilities in Preview. For an unsupported or reduced-motion display, offer an explicitly reviewed still poster where supported, or let the GM change the selection. Make any change to audio explicit. Keep the existing text-only handout rules.

**Pass when** both screens can play, pause and seek a cinematic together. Send sound to Screen 1 only and inspect Screen 2's copy for any audio stream. Repeat with both audible, then mute Screen 2 and verify it can unmute in sync. Test all end behaviours, a silent clip, interrupted buffering, Blank during a seek and **Stop all audio** while the film continues.

### 7. Add looping video behind scene layers

Reuse the video controls for **Add item → Video**. Start with one looping background per scene. Support position, resize, fit, crop, lock, hide and placement behind portraits, captions, maps and turn order. Hiding the video stops its associated sound. Independent scene tracks keep playing.

The [renderer](../../src-tauri/src/table/share/scene/raster.rs) uses an opaque PNG for ordinary scenes and a transparent overlay for scenes with moving video. The receiver fits both to the same canvas. Only send a background that is safe to view independently of the overlay. During a coordinated switch the host rechecks the previous film and picture. The receiver may freeze that frame until the new picture is confirmed, within the original display lease. Blank or loss of approval clears it. Keep fog, hidden layers and private content on the host.

**Pass when** reference marks on the video and overlay stay aligned at 720p, 1080p and portrait sizes after a resize, crop or map pan. Compare dropped frames and audio interruptions on Android TV with and without rapid portrait, fog and turn-order updates. Verify uninterrupted looping and inspect both layers independently for hidden content. If the device cannot keep up, offer the reviewed poster in Preview.

### 8. Evaluate optional YouTube import

The [desktop importer](scene-media-import.md) uses the DisTube fork of ytdl-core for explicitly authorised, single-video imports. See the [GM guide](../playing-at-the-table.md#import-from-youtube) for setup and local alternatives. Use **Prepare for scenes** from step 2 on the downloaded file.

**Pass when** an authorised import plays with the internet disconnected, failed or cancelled downloads leave no library entry and no online request occurs during campaign open, preview, Show or reconnect. Local import must remain usable if the downloader is unavailable.

## Release checks

Run the [project checks](../../AGENTS.md#checks) and `pnpm test:scenes`. With FFmpeg and Chromium available, run the opt-in checks from the project root.

```sh
pnpm rust:test native_clip_preview -- --ignored --nocapture
pnpm rust:test three_hour_video -- --ignored --nocapture
pnpm rust:test ffmpeg_cut -- --ignored --nocapture
pnpm rust:test prepared_audio_over_the_lan -- --ignored --nocapture
pnpm rust:test browser_display_walkthrough -- --ignored --nocapture
pnpm rust:test browser_media_walkthrough -- --ignored --nocapture
node tests/browser/screen-playback.mjs
```

The standalone browser test uses `FFMPEG` or the executable on PATH. The Rust tests use the same FFmpeg lookup as the application. These checks exercise software timing and decoding on the test computer.

The Windows regression run also covered [restoring approved media](../../src-tauri/src/storage/backup.rs), a failed group switch, the loss of a ready buffer, GM takeover, a stale command during a fade and interruption during calibration. [Picture latency and source redraw checks](../../src-tauri/src/table/server/live/tests/screens/pictures/performance.rs) passed in smoke mode with one, two and eight simulated displays. The longer benchmark and the ten-minute physical timing test remain separate.

Repeat the [physical display checks](screen-mode.md#delivery-and-acceptance) with a browser and installed Android TV. Record device models, formats, startup delay, drift, memory and behaviour on Wi-Fi loss. Test a remote GM, an older receiver, a changed file during playback and emergency Blank during a transition. Update the guide and roadmap as each capability ships.
