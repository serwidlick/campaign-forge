# Faster preparation and playback for long videos

**Fast preparation for compatible whole MP4s · 14 December 2026 · [Scene audio and video](scene-media.md) · [YouTube import](scene-media-import.md)**

The desktop player now supplies a seek index to the WebView when reviewing a prepared copy. The Media dialog can reopen a matching copy and reports elapsed time and the active stage for new jobs. New H.264 encodes use up to eight encoder threads. The screen player protects the current keyframe group and clamps seeks to the last sample in each track.

**Use fast preparation** is on by default for full MP4s. The [preparation job](../../src-tauri/src/storage/scenes/clips/encode.rs) checks the selected tracks, then tries to repackage compatible compressed data in a new container. Trims, audio-only sources, incompatible video and explicit opt-outs use the encoder. See [the privacy decision](#4-allow-remuxing-for-verified-whole-videos).

## Local results and reproduction

On 14 December 2026, both local MP4s retained the picture and selected AAC audio in three successive runs of the Windows test build. Preparation times include the final file checks and saving a usable copy.

| Full video    | H.264 profile | Preparation runs (seconds) | Median |
| ------------- | ------------- | -------------------------- | ------ |
| 1 h 10 m 54 s | High 4.0      | 5.62, 5.25, 4.61           | 5.25 s |
| 2 h 7 m 9 s   | Main 3.1      | 6.40, 5.46, 5.37           | 5.46 s |

The separate private import took 0.49–0.58 seconds in five runs and 23.15 seconds once for the shorter file. The cause of that outlier is unknown. The disk cache and concurrent build load were uncontrolled. WebView2 opened both prepared files and sought to 100 ms before each track ended, then back to the middle. Physical TV playback remains unverified.

The earlier temporary-file experiment took **7.24, 7.42 and 6.38 seconds** on the two-hour reference MP4. It excluded publication, playback and the final original-file check.

The [current local benchmark](../../src-tauri/src/storage/scenes/clips/encode/trial.rs) imports an MP4 into a disposable campaign. It times preparation separately, including staging, validation, indexing, poster generation, a fresh original checksum and publication. It then reads the first, middle and last delivery groups and opens both desktop seek tables. No screen is connected. The timing excludes the player, human review and network delivery.

For an offline comparison, set `CAMPAIGN_FORGE_PLAYBACK_SAMPLE` to a compatible full-length MP4 with stereo AAC and configure FFmpeg as in the [GM guide](../playing-at-the-table.md#prepare-a-playback-copy). The first command measures short CPU samples, optional AMD encoding and untrimmed FFmpeg passes over pipes. The second checks both tracks using the production code. On Windows the third tests desktop seeking near the end and back to the middle in WebView2.

```powershell
node scripts/benchmark-playback.mjs "$env:CAMPAIGN_FORGE_PLAYBACK_SAMPLE" --seconds 120 --runs 3 --amd
pnpm rust:test local_playback_remux_trial -- --ignored --nocapture
pnpm rust:test native_clip_preview -- --ignored --nocapture
```

The benchmark labels sample and untrimmed runs separately. `realtimeMultiple` is the shorter track's reported output time divided by the total time spent processing both tracks. The CPU comparisons include two threads, eight threads and the estimated app setting for this machine. Encodes can differ across machines. Each copy is checked against its own digest.

For production timings, inspect the local browser User Timing entries. `Playback preparation` includes per-stage elapsed milliseconds in `detail`. `Playback preview metadata · video` measures load start to video metadata and `Playback preview start · video` measures Play to actual playback. The equivalent audio entries end in `· audio`. Time spent waiting to press Play is excluded. The measurements contain no file names, campaign IDs or paths.

## What the investigation established

The slow step was **Prepare a playback copy**. The [YouTube importer](../../src-tauri/src/storage/scenes/clips/youtube/convert.rs) could already preserve compatible H.264 and AAC in a private MP4. The previous preparation job decoded and encoded both tracks again, even for a full-length selection. The conversion path still produces silent H.264 Baseline video at 30 fps with a keyframe every second, a separate 48 kHz AAC soundtrack when selected, a poster and verified indexes. Separate tracks let the host withhold sound from individual screens.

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

### 4. Allow remuxing for verified whole videos

**Decision accepted on 14 December 2026.** A whole video may retain the selected H.264 picture and AAC soundtrack. [FFmpeg stream copy](https://ffmpeg.org/ffmpeg.html#Streamcopy) preserves compressed data, including possible embedded information. Strip ordinary metadata, chapters and H.264 supplemental messages. Keep the original file and unselected tracks private. Offer an explicit conversion option for sensitive content or limited receivers. Existing clients that omit the option still request conversion.

The [eligibility checks](../../src-tauri/src/storage/scenes/clips/eligibility.rs) accept a limited set of constant-rate H.264 MP4s through 1080p and 30 fps, with exact profiles `avc1.42C028`, `avc1.4D401F` or `avc1.640028`. Selected AAC-LC must be stereo at 44.1 or 48 kHz with complete packets and no excluded prefix. Validate sample counts, configuration, timestamps, independent seek points and group sizes before publication. These structural checks cannot establish that compressed media contains no hidden data.

| Selection after verification                     | Action                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Matching ready copy                              | Offer immediate preview with its existing access state.                                     |
| Full-length video and selected audio both pass   | Remux into separate verified tracks. Omit audio for a silent selection.                     |
| Only the video passes                            | Preserve video and encode the selected audio.                                               |
| Trim, unsupported video or uncertain eligibility | Encode from the checked snapshot. Stop on source change, cancellation or integrity failure. |

- [x] Use separate FFmpeg passes for picture and audio. Hash and index in bounded chunks. Publish only complete, verified outputs through Rust storage.
- [x] Preserve actual codec identifiers, sample rates and presentation times. Compare each output timestamp with its expected slot using [signed composition offsets and disabled automatic timestamp shifting](https://ffmpeg.org/ffmpeg-formats.html#Fragmentation).
- [ ] Validate independent decoding of each delivery unit with its initialisation data. The final 19 frames required the preceding keyframe. Group those fragments in one indexed unit or fall back to encoding. The largest measured grouped video unit was 131,914 bytes and audio 49,604 bytes. Enforce the 2 MiB limit after grouping.
- [x] Keep existing v1 approval bytes unchanged. Version 2 [records](../../src-tauri/src/storage/scenes/clips/prepared.rs) bind remux details, source, selection and generated file digests. Verify every delivery unit and preserve revocation and explicit Show.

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

If a regression appears, untick **Use fast preparation**, prepare a converted copy and explicitly replace the affected scene reference. Existing records and originals remain unchanged. Keep conversion and full-file verification outside live Show and polling.
