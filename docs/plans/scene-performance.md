# Scene delivery measurements

**14 December 2026 · [Scene workflows, Phase 4](scene-workflows.md#phase-4-performance) · synthetic Windows loopback**

Plain map pans reached the GM in 29.3 ms on one display, down from 79.9 ms. Eight receivers, one deliberately delayed, took 110.3 ms, down from 171.2 ms. All nine stops in each run matched the normal full-size PNG. **These are simulated confirmations. Physical TV, Wi-Fi and Android TV latency remain unmeasured.**

## Workload

The [opt-in Rust test](../../src-tauri/src/table/server/live/tests/screens/pictures/performance.rs) creates an isolated campaign with a generated 2048 × 1152 JPEG (91,039 bytes), a public pin, a hidden slot and a separate caption. An authorised remote GM drives the actual HTTP handlers over loopback. Each receiver reports 1280 × 720, downloads a flattened PNG, decodes it, confirms the current frame and acknowledges the revision. The last of two or eight receivers waits another 70 ms after decode. This represents an acknowledgement delay, with no real compositor or LAN involved.

Each run used the same Windows GNU Rust test profile and PC. For each receiver count it performed three 30-second pans at 2× zoom, first plain then annotated, and 20 alternating caption and image swaps after each pan. At most one frame was in flight. A 60 Hz position stream was sampled at each opportunity. Coalesced counts estimate skipped intermediate positions. Stops compare the received PNG digest with a fresh full-quality private render. Measurements use monotonic elapsed times on each side. GM time includes the request and all receipts. Paint time runs from host publication until the last receiver acknowledgement. Render includes source resolution, encode includes the comparison thumbnail. File, protocol and scheduling overheads remain in GM time.

## Results

Times are median / p95 in milliseconds. **Full** uses 1920 × 1080 throughout. **Motion** keeps full resolution for swaps, annotations, composite layouts and the final picture. It uses 960 × 540 for eligible plain pans after all receivers advertise compatible motion and inline picture support.

| TVs | Workload  | GM full     | GM motion   | Render full | Render motion | Encode full | Encode motion | Last paint full | Last paint motion |
| --- | --------- | ----------- | ----------- | ----------- | ------------- | ----------- | ------------- | --------------- | ----------------- |
| 1   | pan       | 79.9/95.8   | 29.3/35.5   | 40.8/45.7   | 11.7/13.9     | 27.4/32.9   | 9.4/12.7      | 8.5/11.9        | 5.4/7.4           |
| 1   | annotated | 80.1/97.4   | 80.3/103.9  | 40.9/47.1   | 40.6/48.2     | 27.6/37     | 28.1/40.7     | 8.6/11.7        | 8.8/11.8          |
| 1   | caption   | 27/31.2     | 27.4/36.9   | 4.6/5.8     | 4.6/5.7       | 14.4/18.8   | 14.7/22.2     | 4.9/6.5         | 5.5/6.8           |
| 1   | image     | 89.7/103    | 92.1/115.6  | 39.8/44.6   | 39.6/49.5     | 36/44.1     | 37.2/52.6     | 10.3/14.9       | 10.8/13.1         |
| 2   | pan       | 156.9/174.8 | 108.8/112.1 | 40.6/47.5   | 11.7/13.6     | 27.5/37.7   | 9/12.6        | 86.6/98.5       | 85.2/88.3         |
| 2   | annotated | 156.4/173.6 | 168.8/186.9 | 40.4/47.2   | 40.5/48.4     | 27.3/36.8   | 28.8/41.7     | 86/99.2         | 86.8/99.4         |
| 2   | caption   | 107.3/112.6 | 108.7/124.3 | 4.8/6.5     | 4.8/6.3       | 14.2/18.4   | 18.2/23.7     | 84.9/89.4       | 85.7/94           |
| 2   | image     | 172.7/189.4 | 187.9/203.2 | 39.4/44.9   | 45.3/49.6     | 36.3/44.6   | 45.5/56.9     | 93.4/101.4      | 94/99.7           |
| 8   | pan       | 171.2/186.5 | 110.3/125.4 | 41.1/47.5   | 12/14.7       | 27.9/36.4   | 9.4/14.8      | 98.7/103.6      | 86/98.1           |
| 8   | annotated | 171.2/174   | 171.4/186.1 | 40.8/44.8   | 40.2/46.3     | 27.7/34.3   | 28.6/37.7     | 98.2/102.7      | 98.7/103.1        |
| 8   | caption   | 109.7/124.3 | 108.6/123.3 | 4.8/6.3     | 4.5/6         | 15/24.3     | 14.2/17.1     | 87.6/95.8       | 86.2/92.4         |
| 8   | image     | 186.9/204.5 | 187.1/202.1 | 39.8/48.9   | 39.4/47.4     | 37.9/50     | 37.7/45.6     | 100.7/107.5     | 103/108.7         |

The three plain-pan GM medians were 79.9, 80.2 and 79.3 ms with one TV before the change, then 29.7, 29.2 and 29.0 ms. Two TVs went from 156.2–169.8 to 108.7–108.9 ms. Eight went from 171.0–171.9 to 109.6–111.1 ms. The plain-pan gain exceeded variation across repetitions. Other workloads saw no consistent improvement. The two-TV image median rose from 172.7 to 187.9 ms, so repeat on target devices before setting a performance budget.

| TVs | Per-display full                                                                           | Per-display motion                                                                       | Final stop full, three trials | Final stop motion, three trials |
| --- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------- |
| 1   | 8.5/11.8                                                                                   | 6.1/10.8                                                                                 | 110, 131, 81                  | 133, 113, 159                   |
| 2   | 10.5/13.1 · 86.5/99.1                                                                      | 7.7/13.1 · 85.8/98.2                                                                     | 172, 267, 283                 | 174, 342, 199                   |
| 8   | 14.4/19.8 · 16/20.5 · 16.3/20.2 · 16.7/21.1 · 16.9/20.6 · 17.2/20.9 · 17.3/21 · 98.2/103.7 | 11.4/18.8 · 12.2/19 · 12.4/19.3 · 12.7/19.7 · 12.7/19.8 · 13/19.8 · 13/20.1 · 93.1/102.7 | 232, 374, 282                 | 189, 313, 296                   |

The stop follows the annotated half and includes waiting for an outstanding request. None of these runs missed a confirmation. No improvement in stop latency is claimed. In the separate [Edge input check](../../tests/browser/scene-input.mjs), three out-and-back drags produced 354 changed positions per configuration. With one, two and eight simulated rows, the median was 31.5 ms before and after. P95 was 32.1, 32.2 and 32.0 ms before, then 32.2 ms for each. This is an event-to-second-animation-callback proxy with a changed bounding box and local mock acknowledgements. It estimates a browser paint opportunity.

| Run       | TVs | Frames | Coalesced | Full file scans | PNG MiB across receivers |
| --------- | --- | ------ | --------- | --------------- | ------------------------ |
| Full      | 1   | 1155   | 4308      | 4533            | 439.53                   |
| Full      | 2   | 618    | 4845      | 3561            | 472.88                   |
| Full      | 8   | 588    | 4875      | 10077           | 1795.43                  |
| Up filter | 1   | 1133   | 4330      | 4445            | 521.05                   |
| Up filter | 2   | 575    | 4888      | 3303            | 529.52                   |
| Up filter | 8   | 581    | 4882      | 9951            | 2142.24                  |
| Motion    | 1   | 2064   | 3399      | 8169            | 463.75                   |
| Motion    | 2   | 743    | 4720      | 4311            | 386.33                   |
| Motion    | 8   | 714    | 4749      | 12345           | 1493.62                  |

The full, alternate and motion runs took 295.47, 296.16 and 296.12 seconds. Process CPU seconds were approximately 235.6, 234.3 and 221.5. Peak working sets were 103.4, 124.5 and 120.5 MiB. The figures include the GM, host, test fixture and all receivers in one process, sampled every 500 ms. There was other development activity on the machine. PNG totals exclude headers and control messages. With one TV the faster loop sent more frames, increasing total traffic and scans.

## Verification after integrating fog and turn order

A fourth run used the same public, unprotected fixture after the host gained protected-map and encounter checks. The nine final PNGs again matched the full-size render. The run took 295.38 s, using about 220.5 process CPU seconds and a peak working set of 121.3 MiB. Values below give GM input to confirmation in milliseconds, median / p95. This repeat checks for regression on the original workload. Protected maps always use full frames and need their own device measurements.

| Receivers | Plain pan     | Annotated pan | Caption       | Image         |
| --------- | ------------- | ------------- | ------------- | ------------- |
| 1         | 29.9 / 33.8   | 81.2 / 87.8   | 27.0 / 33.6   | 91.2 / 96.5   |
| 2         | 109.1 / 123.9 | 169.0 / 186.8 | 108.0 / 112.2 | 172.3 / 174.7 |
| 8         | 109.9 / 125.2 | 171.6 / 185.9 | 108.7 / 125.0 | 188.0 / 202.5 |

## Source edits across displays

On 14 December 2026 the `scene_source_work` loopback test moved a shared pin on a 2048 × 1152 map. Each TV showed the same scene with two copies of the map, one plain and one annotated. The counts cover the GM save and host redraw. They exclude initial presentation, subsequent receiver polls and the independent preview used for comparison. Every received PNG matched that preview byte for byte and differed from the original.

| TVs | Campaign scans before | Scans after | Image checks before | Checks after |
| --- | --------------------: | ----------: | ------------------: | -----------: |
| 1   |                     4 |           4 |                   8 |            4 |
| 2   |                     6 |           5 |                  12 |            5 |
| 8   |                    18 |          11 |                  36 |           11 |

A scan visits the campaign elements to resolve sources. An image check compares a source against the screen media library and computes its digest. The test makes no latency estimate. Run this test by itself because its counters are process-wide.

```powershell
pnpm rust:test scene_source_work -- --ignored --nocapture --test-threads=1
```

### Where the work happens

- The [editor catalog](../../src/features/scenes/model.ts) indexes each immutable source list on first use. Saving a scene keeps unchanged media and library entries. A source edit or revoked approval still invalidates affected previews.
- The [GM controller](../../src/features/table/screen-controller.ts) compares [screen status](../../src/features/table/screen-status.ts) before notifying subscribers. Pairing, paint, size and connection changes can arrive without a new revision. A newer confirmed frame can bypass one stalled pointer request. Moves and Hide stay ordered on the same frame.
- [Scene resolution](../../src-tauri/src/table/share/scene.rs) shares up to 16 MiB of checked images across repeated layers of the same source within one pass. Each layer still applies its own annotation choices. [Map publication](../../src-tauri/src/table/share/fog.rs) checks the audience and mask before reading the image for a possible map link.
- [Source renewal](../../src-tauri/src/table/server/screen/renewal.rs) shares the render and the check of the previous source version only for matching scenes and approvals within the same save attempt. Each display still checks current sources, GM access, revision and lease. [Delivery](../../src-tauri/src/table/server/screen/delivery.rs) applies the same validation to polls and separate frame downloads.
- [Saved copy checks](../../src-tauri/src/table/server/screen/media.rs) read the scene directory once for all displayed layouts in a refresh. An ambiguous, missing or unreadable scene cannot count as a saved copy.

## Decisions and reproduction

- Keep the existing PNG Sub filter. Trying Up increased the single-receiver run from 439.53 to 521.05 MiB and the median pan from 79.9 to 81.4 ms.
- Share repeated reads only within one source resolution. Bound decoded pixel reuse to 96 MiB and 32 entries, keyed by campaign, source and checked bytes. Keep only completed, successful decodes across private scene and playlist writes. Source, media, mixed or unknown changes and campaign switches clear the cache. Delivery, renewal and final render still perform independent permission and source checks.
- Every movement frame has a new revision. A release or 160 ms pause requests a full frame, even at the same position. A later change, stop or Blank cancels obsolete work. The receiver can interpolate only compatible, already public pixels. No generic layout or protected geometry goes over the screen channel.

Run on an idle machine from the repository root with the project Rust toolchain and Edge or Chrome. Set `SCENE_BROWSER` for an alternative Chromium executable. Use `CF_SCENE_SMOKE=1` for a short fixture check only. The full-frame control below uses the current implementation with motion sampling disabled. The original baseline predates the cache change.

```powershell
$env:CF_SCENE_FULL = '1'
pnpm rust:test scene_latency -- --ignored --nocapture > full.log
Remove-Item Env:CF_SCENE_FULL
pnpm rust:test scene_latency -- --ignored --nocapture > motion.log
node tests/browser/scene-metrics.mjs full.log motion.log
$env:CF_SCENE_INPUT = '1'
pnpm test:scenes
Remove-Item Env:CF_SCENE_INPUT
```

Keep local measurements anonymous. The test emits durations, counts and sizes only. For release checks repeat the [physical walkthrough](screen-mode.md#delivery-and-acceptance) and record the actual build, connection, devices and results separately.
