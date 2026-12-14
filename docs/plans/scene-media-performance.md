# Faster preparation and playback for long videos

**Implemented in this checkout · Remuxing is an isolated experiment · 14 December 2026 · [Scene audio and video](scene-media.md) · [YouTube import](scene-media-import.md)**

The desktop player now supplies a seek index to the WebView when reviewing a prepared copy. The Media dialog can reopen a matching copy and reports elapsed time and the active stage for new jobs. New H.264 encodes use up to eight encoder threads. The screen player protects the current keyframe group and clamps seeks to the last sample in each track.

**Shared media still goes through the encoder.** Repackaging compressed streams into a new container (remuxing) is confined to offline tests. The application cannot approve a remux from the test harness. Enabling this for screens depends on the decision and checks in phase 4.

## Local results and reproduction

The [Rust experiment](../../src-tauri/src/storage/scenes/clips/encode/trial.rs) took **7.24, 7.42 and 6.38 seconds** on the reference MP4 described below. The median was 7.24 seconds in the Windows test build. That run spent 1.03 seconds staging, hashing and checking eligibility, 2.64 seconds on audio, 3.24 seconds on video and 0.33 seconds on the poster. The two passes write temporary media and digest-bound indexes, check track endpoints and construct the desktop seek tables. The outputs contained 1,478 video units and 2,528 audio units. Each run discarded all temporary files.

These times exclude publishing a copy, loading the player, human review, approval and delivery. The experiment checks the structure of a narrow set of MP4s. Its timing does not include proving every independent decode or checking for hidden data inside compressed payloads. All three runs used the same machine and file without controlling its disk cache.

For an offline comparison, set `CAMPAIGN_FORGE_PLAYBACK_SAMPLE` to a local, full-length MP4 and configure FFmpeg as in the [GM guide](../playing-at-the-table.md#prepare-a-playback-copy). The first command compares short CPU samples and optional AMD encoding with untrimmed remux passes over pipes. It reports the final timestamp for each pass and checks that it reaches the sample length. It cannot verify coverage of the entire input. The second measures the Rust temporary-file path. It rejects incompatible video and skips audio that fails the packet timing checks. It never calls Show.

```powershell
node scripts/benchmark-playback.mjs "$env:CAMPAIGN_FORGE_PLAYBACK_SAMPLE" --seconds 120 --runs 3 --amd
pnpm rust:test local_playback_remux_trial -- --ignored --nocapture
```

The benchmark labels sample and untrimmed runs separately. `realtimeMultiple` is the shorter track's reported output time divided by the total time spent processing both tracks. The CPU comparisons include two threads, eight threads and the estimated app setting for this machine. Encodes can differ across machines. Each copy is checked against its own digest.

For production timings, inspect the local browser User Timing entries. `Playback preparation` includes per-stage elapsed milliseconds in `detail`. `Playback preview metadata · video` measures load start to video metadata and `Playback preview start · video` measures Play to actual playback. The equivalent audio entries end in `· audio`. Time spent waiting to press Play is excluded. The measurements contain no file names, campaign IDs or paths.

## What the investigation established

The slow step was **Prepare a playback copy**. The [YouTube importer](../../src-tauri/src/storage/scenes/clips/youtube/convert.rs) can already preserve compatible H.264 and AAC in a private MP4. The [preparation job](../../src-tauri/src/storage/scenes/clips/encode.rs) decodes and encodes both tracks again, even for a full-length selection. It produces silent H.264 Baseline video at 30 fps with a keyframe every second, a separate 48 kHz AAC soundtrack when selected, a poster and verified indexes. Separate tracks let the host withhold sound from individual screens.

The Windows reference case was a 2 h 7 min 8.615 s, 284 MB MP4 with 1280 × 718 H.264 Main video at 30000/1001 fps, B-frames and stereo 44.1 kHz AAC. The machine had 16 logical processors and a 2018 FFmpeg build. CPU load varied during the original job.

| Measurement                            | Result                                                             | Scope                                                                                                                                                                |
| -------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing preparation                   | 34 min 13 s                                                        | Snapshot ~1 s, audio 2 min 10 s, video 31 min 50 s, final checks and save ~11 s. Video took 93% of the job.                                                          |
| Desktop startup                        | 107 ms to first data with a front index, seek to 7,000 s by 212 ms | Simulated Edge range requests. Without the index, no first frame within 50 reads of 512 KiB over 6.5 s. Original reached first data in 792 ms.                       |
| Whole-file remux experiment            | 1.834, 1.904, 2.335 and 2.550 s, median **2.12 s**                 | One FFmpeg process reading both streams with in-memory indexing and hashing. Excludes staging, disk output, full validation, poster, publication and player startup. |
| Combined derived tracks                | 3.032 GB → 279.36 MB                                               | 90.8% smaller on this file. The private original stays in the campaign.                                                                                              |
| Media units for one uninterrupted play | 15,238 → 4,006                                                     | Projected from 1,478 grouped video units and 2,528 three-second audio units. Excludes initialisation, retries and seeks.                                             |

**The remux experiment measures processing only.** Treat 5–15 seconds from clicking **Prepare** to a reviewable copy as a target for this file. Measure the complete job before making a performance claim. Repeat the desktop experiment inside Tauri.

## Delivery plan

### 1. Make existing copies fast to open and reuse

- [x] Record elapsed time from clicking **Prepare** through snapshot and hash, each track, verification, poster, publication and first playable frame. Report the active stage, progress and cancellation in the [Media dialog](../../src/features/scenes/ClipPreparation.tsx). Keep diagnostics local and omit titles, paths and media bytes.
- [x] Keep original preview direct. For prepared tracks, use the [verified fragment index](../../src-tauri/src/storage/scenes/clips/fragments.rs) to supply an MP4 segment index (`sidx`) before the first fragment in the [desktop range response](../../src-tauri/src/storage/scenes/clips/desktop.rs). Bound memory by index size, key reuse to the verified revision and invalidate on change. Preserve bytes on disk, approvals and LAN responses.
- [x] Reuse a ready copy only for the same campaign, clip ID, verified source digest, exact range, audio selection including silence and compatible output. Prefer a matching copy already enabled for scenes. Previewing an older private or revoked copy leaves its access unchanged. **Prepare for scenes** makes a newly encoded copy available once verification succeeds.

**Pass when** existing approved copies open without conversion or migration. Test cold open, repeated seeks and byte ranges crossing the inserted index. Aim for first frame and ready-copy reuse under one second each, local seek under 500 ms. Changed, missing or invalid files must fail verification.

### 2. Fix timing and buffering before permitting longer fragments

- [x] Preserve the shared Show clock. Carry each track’s last playable presentation timestamp and clamp seeks independently in [screen playback](../../src-tauri/web/screen-playback.js). Keep integer track ticks and convert absolute times using the actual MP4 timescale. Read composition offsets for B-frames. In the experiment, reject unknown edits and audio that hides leading samples.
- [x] Replace fixed time-based eviction in the [screen buffer](../../src-tauri/web/screen-media-stream.js) with verified random-access boundaries. Keep the current group of pictures and enough data for the next group at the selected speed. Trim future data only on an actual backward jump. Cancel obsolete requests and keep Blank responsive. [Browser buffer removal](https://www.w3.org/TR/media-source-2/#sourcebuffer-coded-frame-removal) can extend to the next keyframe.
- [x] Check the exact codec on each receiver before showing a new scene. Wait for a decoded frame when priming the display as well as [reported capability](https://developer.mozilla.org/en-US/docs/Web/API/MediaCapabilities/decodingInfo). Preserve legacy Baseline routing, the existing still option and explicit audio destinations.

**Pass when** the reference video plays through the final 100 ms, including pause, hold, poster, blank, looping and 2× speed. Its picture ends at 7,628.554 s and audio at 7,628.614 s. The previous shared clamp targeted 7,628.595 s, about 41 ms beyond the picture. Test forward playback with 5–6 second keyframe gaps as well as backwards seeks.

### 3. Speed up conversion for all files that need it

- [x] Benchmark an adaptive software encoder thread count, starting at half the available logical processors, capped at eight. Keep CPU capacity for editing. On the reference PC, two-minute samples took 38–40% less time with eight video threads than with two, including sequential audio.
- [ ] Compare a maintained, pinned FFmpeg test build with the existing executable. Preserve offline installation, restricted local inputs, cancellation and cleanup. Test AMD hardware encoding separately. Its output advertised `avc1.424028` where the current receiver expects `avc1.42C028`. Verify the actual stream and receiver support before enabling it.
- [ ] Keep exact trims on the existing decode-and-encode path. Evaluate quality-based bitrate settings on quiet and high-motion clips before changing defaults. Defer encoding only the cut boundaries until precise exclusion and seamless joins are demonstrated.

**Pass when** repeated full jobs finish faster under comparable load, the editor stays usable, and cancellation, audio selection, picture quality and exact cut tests pass. Software encoding remains available if hardware fails.

### 4. Decide whether whole-file remuxing can be shared

**Decision required before enabling delivery.** The encoder currently promises that no source packet is copied. [FFmpeg stream copy](https://ffmpeg.org/ffmpeg.html#Streamcopy) preserves compressed packets. Clearing tags and removing H.264 supplemental data alone cannot preserve that promise. Until a narrower rule is explicitly accepted and tested, keep remux experiments local and continue encoding shared copies.

If the rule changes, document exactly which compressed picture and audio data may be retained. Validate the tracks independently. Reject hidden edits, excluded preroll, private side data, unexpected tracks, ambiguous timing and unsupported formats. Test H.264 parameter sets and embedded data, AAC ancillary data and padding. A whole-file selection or YouTube origin alone cannot establish eligibility.

| Selection after verification                     | Proposed action                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Matching ready copy                              | Reuse with its existing review state.                                                       |
| Full-length video and selected audio both pass   | Remux into separate verified tracks. Omit audio for a silent selection.                     |
| Only the video passes                            | Preserve video and encode the selected audio.                                               |
| Trim, unsupported video or uncertain eligibility | Encode from the checked snapshot. Stop on source change, cancellation or integrity failure. |

- [ ] Start with separate FFmpeg passes. In matched trials they cost about 0.11 s extra and preserve the [progress channel](../../src-tauri/src/storage/scenes/clips/ffmpeg_progress.rs). Hash and index in bounded chunks. Publish only complete, verified outputs through Rust storage.
- [ ] Preserve actual codec identifiers, sample rates and presentation times. Compare all frames and packets against the selected timeline. The experiment matched 228,628 video and 328,537 audio timestamps after correcting a one-frame shift with [signed composition offsets and disabled automatic timestamp shifting](https://ffmpeg.org/ffmpeg-formats.html#Fragmentation). Recheck on every supported build.
- [ ] Validate independent decoding of each delivery unit with its initialisation data. The final 19 frames required the preceding keyframe. Group those fragments in one indexed unit or fall back to encoding. The largest measured grouped video unit was 131,914 bytes and audio 49,604 bytes. Enforce the 2 MiB limit after grouping.
- [ ] Version any new [prepared record](../../src-tauri/src/storage/scenes/clips/prepared.rs) and index format. Bind approval to source, selection, timing, codec and derived bytes. Require fresh review for changed outputs. Keep [sharing rules](../../src-tauri/src/table/share.rs) authoritative and never serve a private original.

**Pass when** the decision is recorded, every permitted output passes the checks below and unsupported cases fall back safely. A receiver mismatch during Show must never trigger an unreviewed substitution.

## Verification and rollout

Run the [existing release checks](scene-media.md#release-checks). The native WebView2 test includes prepared picture and sound when FFmpeg has both libx264 and AAC encoders. The three-hour fixture measures import responsiveness. Measure preparation separately with the local benchmarks above.

| Test                     | Evidence required                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Matched performance      | Run baseline and candidate at least three times each on the same PC, separating cold and warm starts. Report individual runs, median, peak memory, CPU load, disk bytes, first frame and seek latency. Time automatic work separately from human review.                                                                                     |
| Privacy and integrity    | Place identifiable markers in excluded frames, alternate audio, hidden edits, metadata and ancillary data. Reassemble delivered bytes, verify approved hashes and check that no marker escapes. Excluded TVs receive zero audio bytes.                                                                                                       |
| Failure and recovery     | Cancel during each stage, switch campaigns, exhaust disk space, alter a file, revoke approval mid-transfer and restore a backup. No partial output becomes playable. Existing approved copies remain usable after restart.                                                                                                                   |
| Limits and compatibility | Exercise 2 MiB per unit, 14,404 index entries including initialisation, 150,000 timestamps per program and 4 MiB receiver manifests with active and pending programs. Include older receivers, high motion and four-hour boundaries.                                                                                                         |
| Physical playback        | Run offline with Tauri, a browser and Android TV. Record timecodes and clicks at start, after seeks and loops, after ten minutes and at the end. Check drift, Wi-Fi loss, reconnect and Blank during transfer. Aim for ≤30 ms calibrated speaker separation and ≤500 ms connected Blank. Stop by the original 15-second permission deadline. |

Release phases 1–3 independently as each passes. Keep the remux path disabled until its separate decision and device checks pass. If a regression appears, disable new remux creation and delivery, preserve originals and existing records, and offer a newly encoded copy for explicit review. Keep conversion and full-file verification outside live Show and polling.
