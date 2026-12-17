# One way to combine visual cues

**Implemented in this checkout.** Cues, Preview, the GM monitor and TVs use the same drawing order. Together groups support independent stops, repeated effects and separate copies of linked sounds. The host and clients require playback revision 1. Scene and effect files keep their existing format. Physical TV timing, Wi-Fi recovery and the coordinated upgrade and rollback exercise remain release checks.

**Custom effect check.** Use **Create effect** to make drifting lantern ash. Choose **Save as new**, then add it twice from **My effects** alongside Waves in a Together group. Give Waves 30 seconds. Set the first copy to 25% for 10 seconds and the second to 75% for 20 seconds. During **Try all**, change the first copy to 40%, then stop it. The second and Waves must continue on their original clocks. Save and reopen the scene. Verify the copies reopen at 40% and 75%, with their respective durations, and the saved library effect is unchanged.

**Delivery plan after two independent Codex reviews · 17 December 2026**

Use **Cues → New group → Together** to combine effects. Drag in Snowfall, Embers, two Waves cues and a Title. Give each cue 30 seconds for this exercise. **Try all** previews the group privately. **Play all** starts it on the selected screens. Stop one Waves row, play it again on its own, then stop the group. Only the restarted Waves should remain.

This is the cue work for the wider proposal, _One playback system for Scenes, Screens, Audio and Cues_. It supersedes the slot limits and layer-building workflow in the [original plan](scene-visual-cues.md). The aim is one playback system for every effect, including custom effects. A separate campaign conversion, audio group redesign and release packaging belong to the wider proposal.

## Starting point at review

The `codex/shared-visual-overlay` working tree based on `d653014` already has the Cues workspace, group reuse, Strength labels, whole-button stop and a shared renderer. Different rows can use the same effect. **Combine as layers** and the separate layer editor have been removed. The overlay changes were uncommitted at review time. Capture the reviewed changes once when integrating, including the new [active cue code](../../src-tauri/src/table/server/screen/visual/active.rs) and [appearance editor](../../src/features/scenes/effects/EffectAppearance.tsx).

Existing scene and effect files contain the IDs and drawing settings the overlay needs. Keep a saved multipart appearance as one cue, including its timing, drawing order, hidden parts, links and sound. An ungrouped list behaves like Individual. Opening a scene must leave the files untouched. If the wider format upgrade proceeds, its offline converter owns any file changes. Fresh and converted scenes must use the same playback code.

The following steps record the gaps identified during review and the checks for each change.

**Delivery order.** Record the current behaviour on disposable copies. Agree the protocol and row behaviour in step 1, then implement the play identity and stop rules in step 2. Use those rules for private rehearsal, sound and images. Sound and image work can run in parallel. Integrate with the shared protocol check before step 5. Switch deployed clients together after the checks pass. Keep any intermediate builds isolated from real campaigns.

## 1. Define the shared behaviour and protocol

- Keep **Individual** for organising separate buttons and **Together** for starting several rows on one clock. A row belongs to one group at most. **Reuse group** copies a saved group with new IDs and one undo. Clear automatic bindings, drop sound links across scenes and keep a map link only when the destination is unambiguous. Show which links need attention. Reject a copy that would exceed 12 cues or 12 groups before changing the draft.
- Keep per-row duration, Strength where applicable, and an optional sound. Weather including Waves can stay on. Use the saved row order for simultaneous starts. Paint weather behind titles, cards, rings and borders. Earlier weather sits on top of later weather. Later foreground cues sit on top of earlier ones. Keep the same order in [Try all](../../src/features/scenes/CuePreview.tsx), [Preview](../../src/features/scenes/presentation/PreviewFrames.tsx), the GM monitor and the [TV](../../src-tauri/web/screen-cues.js), even when images finish loading out of order.
- Use the wider proposal's single playback revision for the host, joined GM, monitor, browser TV and installed receiver. The old `visualStack` flag and paint reports allowed an old client to pair. Use a read-only preflight and a versioned pairing endpoint. Check the revision before allocating a seat, consuming a pairing attempt or changing a show. Require it on playback commands, polls and asset reads. Give mismatched clients an update or reload instruction. Remove superseded visual negotiation when the shared check lands. Keep reduced motion, rendering limits and device checks.

**Pass when** a current GM and TV can pair, show and blank. An incompatible peer in either direction cannot start or change playback. An existing show and ordinary player connections survive a failed attempt.

## 2. Make stops, triggers and receipts independent

The [GM](../../src/features/table/screen-visuals.ts) and [host](../../src-tauri/src/table/server/screen/visual/control.rs) used to compare a screen-wide sequence on Stop. Expiry of an unrelated cue could invalidate a valid click. The [host](../../src-tauri/src/table/server/screen/visual.rs) also suppressed automatic cues while a manual foreground cue was active.

- Keep the stable cue ID for editing. Include the play sequence in each GM [active row and result](../../src-tauri/src/table/server/screen/visual.rs) and [TypeScript contract](../../src/lib/types.ts). A group request ID is shared by several rows. Use the screen, pairing, presentation and per-screen play sequence to match a stop or receipt to one play.
- Capture the intended plays when the GM presses Stop. Preserve current authorisation, picture checks, request deduplication and deadlines. Check each captured play at the host, including its group ownership. Ignore finished members, spare newer plays and report the result per screen. An unrelated sequence change must never prevent a valid stop. Keep **Blank** immediate.
- Keep one automatic binding per event. Queue Show and public Turn independently against the confirmed picture. A manual play has priority only for the same row. Update [renewal](../../src-tauri/src/table/server/screen/renewal.rs) as well as the queue. Drop expired events. Clear pending work on a new show, loss of the picture or Blank.
- Validate all targets before a Together start. A known failure starts nothing. After acceptance, keep a bounded result for each member of every effect kind. Match a receipt to its actual play even after another row changes the screen sequence. A delayed receipt cannot revive a stopped or expired play. Identify a missed member and TV in [Now playing](../../src/features/table/use-visual-delivery.ts) for both local and joined GMs. Keep successful members running. Never retry a failed start automatically.

**Pass when** Thunder expiring cannot block Stop on Rain. Rain expiring on TV 1 must still let the GM stop it on TV 2. A delayed stop or paint receipt cannot affect a newer Rain. A short Title that expires unpainted on TV 2 is reported even after another cue starts. Test a split audience, two shows of the same scene, an expiry during pan, manual Title with automatic Rain, simultaneous Show and Turn, same-row manual priority, reconnect and Blank during a pending start.

### Make private rehearsal match live controls

The editor used to select one trial at a time and Preview listed solo buttons. Both needed shared controls.

- Use [one private playback model](../../src/features/scenes/use-visual-trial.ts) in the [Cues workspace](../../src/features/scenes/CueWorkspace.tsx) and Preview. Show group and row controls in both. Track pending, active, stopped and failed members separately. Stopping one row during **Try all** must leave the others running. A Strength edit keeps the clock running. Keep **Try all** silent. Preserve existing private sound audition where explicitly selected. Never dispatch to a TV from rehearsal.
- Show the failed row when a source check or image decode fails. If preparation fails, cancel the whole pending group. After playback starts, end only failed members. Clear stale Stop buttons and let the GM retry with one tap after correcting the source. Changing scenes or cancelling must discard late images and stop preview audio.
- Label the [live percentage](../../src/features/table/VisualCueControls.tsx) **Strength**. In a [folded group](../../src/features/table/VisualCueGroups.tsx) distinguish cues that Group Stop will end from solo plays. Name the affected screens when they differ.

**Pass when** the opening example works in both rehearsals and live with mouse, touch and keyboard. Check a narrow phone, a folded group, one failed card and a cancel during decode. Save, reopen, copy and undo a group. Confirm the original is unchanged.

## 3. Give linked sounds the same independence

The [GM checks](../../src/features/table/screen-visuals.ts) and [mixer](../../src-tauri/src/table/server/screen/playback/commands.rs) previously rejected a Together group that used the same sound twice. A non-overlapping trigger could also take over the same track's voice.

- Allocate a voice for each linked play on each routed speaker. Preserve standalone Audio playback. Release only the matching voice on stop, expiry, failure, revocation or replay. A held effect plays its sound once. **Stop all audio** silences sound without stopping the visuals.
- Check routing, effective manual one-shot eligibility, approval and capacity on every target before committing. Respect eight extra voices and 32 total channels per speaker. Count releases and new starts together. A silent TV needs no voice. If a required sound cannot play, explain why and offer an explicit visuals-only retry.

**Pass when** two Waves cues linked to one track can play alongside a standalone copy. Exercise pause, restart, group stop, a silent TV and one speaker at capacity. No partial start, interrupted unrelated sound or leaked voice is acceptable.

## 4. Keep images private and control messages small

The [installed receiver](../../src-tauri/src/table/receiver.rs) caps successful JSON polls at 4 MiB. Several cards could exceed this because their first [TV snapshot](../../src-tauri/src/table/server/screen/visual/active.rs) included image bytes.

- Fetch cards and artwork through bounded, authenticated requests keyed to the active play. Reuse the [approved artwork delivery path](../../src-tauri/src/table/server/screen/delivery.rs) and [monitor checks](../../src-tauri/src/table/server/screen/observer.rs). Recheck the current pairing, presentation, occurrence, expiry and source approval before returning pixels. Keep private labels, paths, source IDs and image bytes out of poll JSON.
- Bound image concurrency separately in the browser and in the installed Rust bridge. The current bridge limits media and segment reads. An aborted web request may still hold a Rust transfer open. Keep the image slot occupied until the underlying transfer ends. Leave capacity for base frames, polls, Blank, video and sound. Cancel on stop, Blank or revocation and discard late responses. Withdraw the affected picture and its sound together. A camera move must preserve surviving effects and their deadlines.

**Pass when** all 12 valid, large cards paint and earn 12 distinct confirmations during a 30-second group on an installed receiver playing video and sound. Run a separate test with one failed decode. Require 11 confirmations and one named failure. Revoke an image used by two rows and verify only those rows and their linked voices end. Test a hidden map detail, out-of-order decodes, a stale request after re-pairing and Blank during transfer. Check the 1,024-byte request limits on the host and installed receiver with maximum receipts and media metadata. Send oversized or non-ASCII inline header content through the JSON body.

## 5. Verify and release the integrated build

1. Add the failure cases above before each fix. Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:scenes`, `node tests/browser/display-parity.mjs`, `pnpm build`, `pnpm rust:check`, `pnpm rust:clippy`, `pnpm rust:test` and `pnpm rust:audit`. Run `cargo fmt --check` in `src-tauri`. Include the scene walkthrough in [CI](../../.github/workflows/ci.yml).
2. Run `browser_display_walkthrough` and `browser_media_walkthrough` separately. Exercise one, two and eight simulated TVs. Check 12 concurrent effects, including repeated weather, custom drawings and foreground cues. Verify one screen flash at most for overlapping Thunder and none with reduced motion. Compare hardware rendering and software fallback. Inspect for accumulating canvases, timers and audio voices after repeated plays.
3. Repeat on physical browser and installed TVs over Wi-Fi with a joined GM. Record device, renderer, first paint, paired start skew, missed members, dropped frames and audio interruptions. Use the [existing LAN targets](scene-visual-cues.md#release-checks) over 30 starts per condition. Aim for 95% within 500 ms of the click and 95% of paired starts within 100 ms of one another. Report local loopback separately.
4. Block promotion on leaked content, stale replays, wrong stops, silent failures or unintended audio interruption. Investigate missed timing targets before release. Update the [GM guide](../playing-at-the-table.md) and [developer guide](../scene-effects.md). Coordinate the cutover with the wider plan. Upgrade host and installed clients together and reload TV tabs. Rehearse returning to a matched previous build using a disposable copy. If campaign files were converted, follow the wider recovery procedure.

**Done when** the opening example passes on real displays, all intended cues and sounds are accounted for, and no old visual playback path is needed.

### Local verification on 17 December 2026

Two Chromium displays ran on one Windows machine. Each measurement covers 30 starts per effect family. Times are estimated 95th percentiles in milliseconds. The paint estimate uses the first animation frame after the cue appears in the page.

| Display configuration                   | Atmosphere to paint | Atmosphere start gap | Weather to paint | Weather start gap |
| --------------------------------------- | ------------------: | -------------------: | ---------------: | ----------------: |
| Software rendering with CSS weather     |                 102 |                   13 |              105 |                17 |
| Radeon 780M with WebGL weather          |                 102 |                   17 |              101 |                 4 |
| Radeon 780M with video and routed sound |                 115 |                   15 |              117 |                17 |

Before the fallback change, running weather shaders on SwiftShader produced a 185 ms gap. Asking the browser to flag slow WebGL let those displays use the existing CSS effects. Both display modes passed the comparison with the GM monitor and private preview.

During the measured video runs, neither display dropped a video frame or interrupted audio. Both displayed all 12 cards. An invalid image on the second display affected just that card. The Rust tests separately exercised the installed receiver transport with large images and the host with eight simulated displays. Physical installed receivers, Wi-Fi performance and recovery after deployment remain unverified.
