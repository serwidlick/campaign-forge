# Scene item quality and missing components

**Implemented here · physical rehearsal pending · 17 December 2026 · [Scenes](scenes.md) · [Screen mode](screen-mode.md) · [Roadmap item 21](../../ROADMAP.md#playing-together)**

A GM should be able to prepare a scene, see exactly what players will get, fix a problem and run it without losing the last confirmed picture. Map sets the standard. Each item needs useful controls for its content, predictable framing, a clear explanation when it cannot be shown and a safe way to operate it during play.

## Scope and order

Implementation baseline is `origin/development` at `0ec9fcf`. Its source tree matches the audited playback branch at `633ec2c`. [Playback unification](scene-playback-unification.md) has landed. Use scene v13, template v2, prepared media v3 and playback revision 2. Keep historical data in the offline conversion path.

| Order | Deliverable                                                                  | Dependency                                                                 |
| ----- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1     | Video placement, distinct layer names and paged output                       | Small independent fixes with regression tests. Ship video placement first. |
| 2     | One host check and live-edit recovery path, then readiness and caption fixes | Agree the GM command contract before building inspectors.                  |
| 3     | Battle framing, grid and token checks, then live camera controls             | Pair each refusal with a remedy. Use stage 2 for validation and feedback.  |
| 4     | Muted manual video rehearsal                                                 | Can proceed alongside stages 2–3 on this baseline.                         |
| 5     | Finish the eight workflows below                                             | Use the previous stages and their tests.                                   |
| 6     | Decide which features need storage changes                                   | Separate proposals. New component types follow the quality checks.         |

Keep the [public content rules](README.md#public-content-rules). Rust owns file access, eligibility and rendering. A GM explanation must never put private sources, original files, campaign IDs or hidden details on a display. Recheck on Show, live updates and renewal. Preserve stable IDs, Markdown, unknown YAML, undo boundaries, drafts, destinations and immediate Blank. Respect 16 foreground layers and 16 shared audio/video tracks. Video stays behind the foreground.

## Eight defects addressed

### 1. Fix the independent editor problems

**1A. An opaque first layer can cover a video.** In [placement](../../src/features/scenes/placement.ts), count visible video as occupied space. Default new Text to a transparent bottom strip, Image, Portrait and Handout to inset cards. Preserve Turn order’s transparent layout. Keep explicit slots, swaps, drops and deliberate full frames. For Map and Battle map, make full coverage a deliberate choice when video is visible. Leave existing saved compositions unchanged.

- **Pass when** [browser tests](../../tests/browser/scene-media.mjs) see moving pixels outside the added layer after Add, Undo, Redo and reopen. Check a video-free scene, hidden-only video, multiple videos and portrait orientation. Merely finding the underlying player is insufficient.

**1B. Layers with the same name are hard to distinguish.** In [Layers](../../src/features/scenes/SceneLayers.tsx) and the [canvas](../../src/features/scenes/SceneCanvas.tsx), show the type alongside the source, reuse the existing icons and add an ordinal for duplicates. Use the same accessible identity for selection, grouping, Hide, Reveal live and Lock. Keep IDs as action targets.

- **Pass when** a GM can select the Battle map or Turn order for one encounter and either of two copies of one portrait by mouse, keyboard and touch. Check long names at narrow widths, then reorder and confirm the intended item still changes.

**1C. A hidden movie disables paged output.** Use one function to tell the preview menu and Handout inspector whether pages are available and why. Keep the existing return type of [pagedSource](../../src/features/scenes/model.ts) by wrapping that function. Use `hasSceneMedia` so hidden video is ignored while audio, including muted tracks, still counts. Require a connected target, one visible eligible Handout or plain Text clue up to 2,000 Unicode characters, no active media and no visual cues. Keep whole-body review and explicit Show.

- **Pass when** 2,000 and 2,001 characters, hide/reveal video, audio, cues and a mixed group including a text-only TV each produce the expected action or reason. Only the approved page or message can reach the display.

### 2. Validate the complete draft before publishing

**Shared prerequisite.** Add a bounded GM-only check through [scene commands](../../src-tauri/src/table/server/screen/media.rs) and [typed wrappers](../../src/lib/tauri.ts). [inspect_layer](../../src-tauri/src/table/share/scene.rs) currently needs a source ID and lacks the canvas. Accept the validated canvas, item geometry and content needed for fitted text and battle checks. Return typed reasons, resolved text layout and approved grid metrics only to the GM. Keep the check read-only. It grants no permission to publish.

- Add an optional `sceneChecks` capability to GM status. A supporting editor opts in on requests. Only send new replies to opted-in GMs. A new editor on an older host must explain how to update before using these operations. An older editor retains the original response contract and all host checks. Verify both combinations preserve the running show. Keep [playback revision 2](../../src-tauri/src/table/mod.rs), stored formats and TV messages unchanged in stages 1–5.
- Validate each outgoing **snapshot** across [immediate and settled frames](../../src/features/scenes/use-live-frames.ts) and [queued updates](../../src/features/table/screen-live.ts), including Add, drop, swap, reveal, resize, orientation, [undo and redo](../../src/features/scenes/editor/use-scene-draft.ts). Reuse unchanged checks. Coalesce typing and pointer movement. Allow one update in flight and only the newest pending candidate. An invalid newer draft cancels any older queued send and its settle timer. A valid in-flight acknowledgement may advance the confirmed copy without overwriting newer local work.
- Bind checks to campaign, live origin, destination, draft revision, canvas and source revisions. Invalidate on audience, source or destination change. Ignore late results after Stop, Blank or session replacement. Never let validation delay Blank. Mark pending or invalid work **Not sent**, give the GM a remedy and resume with the latest valid snapshot.
- In [screen control](../../src-tauri/src/table/server/screen.rs), validate before mutating any slot. For a correctable content or geometry error, recheck GM authority, recipients and the approved picture under the existing commit checks. If all still match, return GM status with `editRejected: { code, itemId }`, unchanged revision and unchanged `liveProof`. Skip waiting for a new receipt on this path. Never classify an error by matching its message.
- Handle this reply before the client’s newer-revision check. Verify origin, epoch, targets, revision and proof, clear the pending send and keep the confirmed copy. Only retry a newer validated draft. Test that neither display changes and the next correction succeeds. Retain the existing stop and recovery paths for stale proof, lost permissions, transport failure or uncertain delivery. A committed source change or revoked permission must trigger [renewal or withdrawal](../../src-tauri/src/table/server/screen/renewal.rs).

**2A. Source readiness is unclear.** Share one result across [Add item](../../src/features/scenes/ItemPicker.tsx), Campaign sources, the canvas and [Readiness](../../src/features/scenes/SceneIssues.tsx). Show private, missing, invalid, unchecked or ready. Do cheap local checks first and ask the host about selected sources and visible items before play. Avoid rendering the entire catalogue. Keep private drafts editable. Offer **Open encounter**, **Open map** or **Relink** through the draft guard.

- Use the [host roster](../../src-tauri/src/table/share/scene/initiative.rs). Require explicit **Show on screen** and 1–24 eligible names for a new board. An alias alone grants no access. Redraw may retain the heading when all names disappear. Keep round, HP, conditions, notes and skipped identities private.
- Test an encounter save from 24 to 25 eligible names with the last one active. Preserve the existing first 24 on redraw, warn the GM about the limit and offer **Open encounter**. Do not highlight a substitute or trigger a turn cue for an omitted combatant. Remove an earlier eligible name and verify the warning clears and the active highlight returns on redraw. Restricted rows never consume a place.
- **Pass when** zero opted-in names, a restricted linked character and a missing, private, fogged or gridless map each give the right explanation. A restricted row cannot block other eligible names. Refusing a choice leaves the live scene intact.

**2B. Partial typing ends live editing.** The [caption field](../../src/features/scenes/SceneItems.tsx) currently sends `1/` while typing `1/2`. Reuse the host’s [plain text rules](../../src-tauri/src/table/share/handout.rs), glyph validation, [wrapping](../../src-tauri/src/table/share/scene/text.rs) and integer tile bounds. Keep incomplete input in a per-draft, per-item buffer across blur and selection. Explain the failure. Send the next valid value promptly. Provide explicit discard or Escape, and Hide or Remove for intentional clearing. Guard Save, Preview, Show and leaving until unsent input is corrected or explicitly discarded. Stop and Blank remain available.

- **Pass when** partial fractions, pasted links, unsupported glyphs and overflow never publish invalid text or disconnect a healthy session. Exercise a slow earlier update, a valid-to-invalid replacement during the 160 ms settle, undo, resize, focus loss, navigation, rejection after a successful check and Blank during a queued edit.

**2C. Border edits change text alignment.** [FrameAppearance](../../src/features/scenes/FrameAppearance.tsx) reports Centre even when [the renderer](../../src-tauri/src/table/share/scene/text.rs) left-aligns unstyled text above three fitted lines. Use the host’s resolved alignment for the inspector and [canvas](../../src/features/scenes/LayerText.tsx). Show Auto with the result while unstyled. The current enum requires a fixed choice on the first border or placement edit. Preserve the current result, show it as fixed and let Reset style restore automatic alignment.

- **Pass when** three and four wrapped lines, handout headings, explicit choices, undo, reset, template and reload agree with the approved output. Test later reflow with the fixed choice. Persistent Auto with a border needs stage 6.

### 3. Keep the battle board playable

**3A. Grid and tokens silently disappear.** The [editor projection](../../src-tauri/src/table/share/scene.rs) bakes the board into the original artwork. The [host renderer](../../src-tauri/src/table/share/scene/battle.rs) draws after fitting and returns without a grid or tokens below 2 px per cell. Ship the remedy together with the check.

1. Give Battle map **Fit**, **Fill**, pan, zoom and Reset in Scenes using existing view data and approved artwork dimensions. Allow keyboard and touch. Offer **Enlarge board** or zoom before a blocked presentation. Warn on opening an existing scene, resizing or changing orientation. Keep small private drafts saveable.
2. Use the host’s full [raster bounds](../../src-tauri/src/table/share/scene/raster.rs) and fitted transform, mirrored by [frameSize and viewport](../../src/features/scenes/editor-layers.ts) with the same rounding. Measure the logical scene raster capped at 1,920 × 1,080 or its portrait equivalent. All destinations receive that composition. Keep any physical readability advice separate. Avoid an image request per pointer move. The approved host preview decides borderline cases.
3. Reject a new Preview, Show or live update below 2 px on a visible board. Show **Not sent** and the remedy. Use one full-size cell calculation for rendering, read-only checks and revalidation, including paths without a drawing tile. Test that motion sampling and the final settled frame always agree on eligibility. Keep approved artwork, grid and tokens aligned at each zoom. Battle’s source ID is an encounter. Never use that ID to resolve map links, private artwork, annotations or bookmarks. Require a shared encounter and public unfogged map with artwork and a valid grid. Keep token movement in Encounters.
4. Treat the **65th eligible on-map token** separately. Replace silent truncation after 64 with a GM-only instruction to reduce the number placed. Count after placement, sharing and linked-page checks. Keep existing initials, downed and active-turn rules. Never report hidden counts. Block an incomplete board. If an encounter save takes a live board over the limit, preserve the save, withdraw affected copies through renewal, explain why and require a fresh Preview and Show after correction. Unrelated screens continue.
5. Before enabling live Battle camera gestures, extend the [client timer check](../../src/features/table/screen-tools.ts) and [host camera comparison](../../src-tauri/src/table/server/screen/live_edit.rs) for fit/view-only changes to visible, unlocked boards. Preserve the timer deadline and linked cues through rapid moves. Keep half-size sampling and interpolation limited to eligible Maps. A source change, lock or Blank cannot inherit a camera-only exception.

**Pass when** a 3,200 × 1,800 map with 8 px cells fitted into a 653 × 1,080 tile reports 1.63 px and offers a working correction. Test just below, at and above 2 px, 64→65 eligible tokens, a restricted or off-map extra token, two rapid pans on Battle alone and alongside Map and Turn order, and a permission change during resize. Compare canvas, host preview, approved PNG and receiver after recovery.

### 4. Rehearse video privately

**4A. Manual clips stay on the poster.** In [PreviewFrames](../../src/features/scenes/presentation/PreviewFrames.tsx), label automatic rehearsal **Play on-show videos**. Give each manual clip a muted private trigger, restart and stop. Use the [receiver clock](../../src-tauri/web/screen-playback.js) with a rehearsal-only trigger per track ID. The current global pause would freeze a manual-first trigger. Run the clock while any trial is active and hold unstarted tracks on their posters. Starting automatic clips must leave running manual clips at their own elapsed times.

- Restore the individual poster on stop. Tear down on dismiss, source change or entry into live editing. Never change saved start modes, play audible sound or dispatch live playback commands. Mark unavailable copies in Layers and reuse Relink. Separate absent remote media from unsupported codecs. Offer a host-approved still or explicit unavailable state for a remote GM. Keep original media private.
- **Pass when** decoded frames from [monitor.webm](../../tests/fixtures/monitor.webm) advance on a manual-first trigger while an automatic sibling remains on its poster. Start the sibling, restart and stop one, then verify the other continues. Test two uses of the same clip, two preview aspect ratios, delay, speed, loop range, verified last sample, hold/poster/blank endings, first-frame-only routing and revoked copies. Assert no live commands or receiver changes.

## 5. Finish each item to the Map standard

Each row is an acceptance test. Use the controls appropriate to that content. Check keyboard and touch, preview and public output, undo and reopen. Stages 1–4 supply the core fixes. Complete the remaining work one row at a time.

| Item       | Content control                               | Frame and layout                             | Explain visibility                                   | During play                                                 |
| ---------- | --------------------------------------------- | -------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| Map        | Keep camera, links and bookmarks              | Reset restores the intended crop             | Explain fog and shared details                       | Two rapid camera moves keep the timer deadline              |
| Battle map | Pan and zoom approved artwork                 | Enlarge a small grid without shifting tokens | Explain grid, missing map and token limits           | Move the camera in Edit live while a turn changes           |
| Turn order | Choose the encounter and preview public names | Offer a paired Encounter layout              | Explain empty or restricted rosters                  | Advance outside Edit live and highlight only eligible turns |
| Image      | Drag focus or move it with keys               | Keep or reset framing on replacement         | Use approved thumbnails and offer Relink             | Recheck a swap and remove revoked art                       |
| Portrait   | Frame a face from the linked page             | Clamp focus after an aspect change           | Explain missing or private portraits                 | Replace the portrait without exposing page text             |
| Video      | Rehearse manual and automatic clips           | Offer full, side and inset presets           | Distinguish missing copy, unavailable host and codec | Verify independent playback and first-frame routing         |
| Text       | Keep unsent input editable                    | Report wrapping and effective alignment      | Explain invalid text or overflow in place            | Correct a caption without ending the show                   |
| Handout    | Inspect the public excerpt                    | Offer pages when the body will not fit       | Flag whole-body review before Show                   | Require fresh approval for changed whole-body content       |

- **Encounter layout** starts a new private draft through the unsaved-change guard. Choose one encounter, show readiness for both items and allow either alone. Place both side by side or stack in portrait as one undoable change. Use one combined check, since [single-source requests](../../src/features/scenes/use-live-sources.ts) supersede one another. Cancel or fail without a partial insertion. Keep encounter advancement separate from scene undo and disabled during Edit live.
- **Image and Portrait** share [picture controls](../../src/features/scenes/PictureControls.tsx) for direct focus and keyboard equivalents. Test swaps between tall and wide sources and explicit Reset. [Video presets](../../src/features/scenes/VideoInspector.tsx) must preserve track ID, audio links, order, locks, poster time and cue timing on undo and save.
- **Now playing** keeps [its existing map controls](../../src/features/table/use-live-map.ts). Battle camera controls in Now playing are a separate extension after Scenes passes. They require approved encounter geometry, destination checks and live-session ownership. Do not route them through private map navigation.

## 6. Decide what needs saved-format support

This implementation keeps scene v13, template v2 and playback revision 2. The GM and host negotiate `sceneChecks` without changing receiver messages. The Encounter layout uses two ordinary layers and the video presets use existing rectangles. Both survive normal save, copy and undo. The five changes below remain proposals because each needs a separate compatibility decision.

| Change                         | Decision for the current release                                                     | Revisit when                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Frame-only locks               | Keep them Map-only. Use the existing full lock elsewhere.                            | Both template and scene validators accept other kinds and camera gestures respect the lock.           |
| Persistent automatic alignment | Resolve the fitted alignment when applying a style. Reset restores automatic layout. | A future style format can represent Auto and round-trip it through older records.                     |
| Video crop and border          | Use existing Fit, Fill and rectangle presets.                                        | A receiver can crop or draw a border identically during playback and on its poster.                   |
| Empty video slots              | Require a prepared clip.                                                             | Template slots can carry track position without media references, approvals or sound links.           |
| Compact Turn order             | Keep the full approved roster.                                                       | The projection can expose only eligible current and next names and retain the single-board cue rules. |

Require a separate review of playback compatibility before changing these formats.

Before enabling each feature, check [scene validation](../../src-tauri/src/storage/scenes.rs), [templates](../../src-tauri/src/storage/scenes/records.rs), [editor records](../../src/features/scenes/records.ts), duplication, comparison, backup, restore, offline conversion and display support. Reserve versions only where needed. Keep templates free of sources, captions, approvals, track links and GM notes. Test mixed-version refusal, round trips, fresh slot IDs, reopening a converted copy and restoring the original.

## Missing components after parity

The [picker](../../src/features/scenes/ItemPicker.tsx) and [Scenes guide](scenes.md#build-a-scene-before-play) now cover seven foreground kinds and Video. The picker explains when video requires the desktop host, a free track, reconnection or leaving Edit live. Audio, Cues and temporary drawing tools retain their existing workspaces.

The five ideas below are proposals, in suggested order. Start with the existing timer behaviour. Before promoting any idea, demonstrate a GM workflow beyond the existing tools, define public output and a safe failure path, and estimate storage and receiver changes. PDF needs a successful offline rendering prototype before scheduling.

| Suggested order     | First usable result                                                                                                                                                     | Boundary to verify                                                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Saved countdown  | Save position, style and duration. Explicitly start, pause and reset it independently of the [temporary timer](../playing-at-the-table.md#point-draw-or-start-a-timer). | Store runtime state on the host, use a shared deadline and test late joins, reconnects, replacement and Blank. Opening a scene cannot start it.           |
| 2. PDF page         | Select one local document page and crop it. Preview and approve the rendered pixels.                                                                                    | Validate a bounded offline renderer first. No PDF, annotations, embedded files, metadata or neighbouring page bytes reach the TV. Recheck source changes. |
| 3. Progress tracker | Advance a public counter, segmented clock or objective list during play.                                                                                                | Only explicit public labels and values. Test concurrent GMs, undo, save and reset without exposing session notes.                                         |
| 4. World date       | Show the [campaign date](../timeline-and-calendar.md) or days to a shared event.                                                                                        | Use calendar arithmetic and stable event IDs. Test renamed eras, deleted or restricted events and calendar changes.                                       |
| 5. Dice result      | Once the [roller](../../ROADMAP.md) exists, let the GM display one selected public result.                                                                              | Require deliberate broadcast. Keep private history and hidden modifiers off screen.                                                                       |

## Verification and handoff

### Local results on 17 December 2026

- TypeScript, lint, Prettier, Rust check and Rust formatting passed. The Node suite passed 708 tests including the optional FFmpeg benchmark. The standard Rust suite passed 544 tests and marked 15 as opt-in. The Windows run used a temporary GNU toolchain and a Common Controls v6 manifest for the test executable.
- Edge exercised [live caption recovery and paired encounter layouts](../../tests/browser/scene-checks.mjs) and [a mixed scene with both encounter layers, a caption and two videos](../../tests/browser/scene-video.mjs). The latter used a decoded WebM fixture with portrait and landscape previews. It checked manual-first playback and verified that the private controls sent no live commands.
- The separate opt-in [two-display walkthrough](../../tests/browser/displays.mjs) passed against a real Rust host on loopback. It covered simultaneous turn and map changes, a disconnect during an update and Blank after recovery. The [FFmpeg walkthrough](../../tests/browser/media-displays.mjs) passed with a generated H.264/AAC video. Both displays dropped video frames during the effects stress test. Neither reported an audio interruption. Seven offline import, conversion and remux tests also passed. The physical Android TV rehearsal remains open.

### Implementation review of PR #110

- A delayed timer grant is now released if Stop live interrupts a pan. Discard and queued Undo clear a rejection when they restore the confirmed frame. Blank invalidates pending corrections.
- When both host renderers are busy, a live draft retries with a capped delay. The status distinguishes unsent changes from confirmed frames. Moving a frame can reuse the last fit check while its rounded pixel size stays the same. Resizing still requires a fresh fit check before the new size can reach a display.
- Hidden Text and Handout layers require an explicit alignment before the first border or placement edit. The editor cannot measure hidden content. A battle warning also offers **Open map** when the linked map exists in the GM’s campaign.
- Editors connected to older hosts keep the update guidance and block operations that depend on the new checks. An older host can omit an undersized grid without warning. A running show stays in place.

### Follow-up checks

- Duplicate foreground names keep their numbers when reordered within the editor. Video numbers follow the playback stack. The canvas, layer list and inspector share the same names.
- A GM can rehearse the remaining approved clips privately after a copy is revoked. The [video test](../../tests/browser/scene-video.mjs) checks each side of a portrait composition and confirms that partial rehearsal leaves connected screens alone.
- The [editor walkthrough](../../tests/browser/scene-checks.mjs) covers Escape, alignment after reopening, and the 2,000-character limit in a group with a text-only screen. The [host tests](../../src-tauri/src/table/server/live/tests/screens/pictures/checks.rs) cover revoked GM access, withdrawing a board while resizing and a turn change between battle pans.

### Repeat before release

- Extend [scene items](../../tests/browser/scene-items.mjs), [live scenes](../../tests/live-scenes.test.mjs), [battle catalogue](../../tests/scene-battle.test.mjs), [preview frames](../../tests/scene-preview-frames.test.mjs), [Rust projection](../../src-tauri/src/table/share/scene/tests.rs) and [encounter redraw](../../src-tauri/src/table/server/live/tests/screens/pictures/encounter_save.rs) checks. Add [timer continuity](../../tests/table-screen.test.mjs) and [editor](../../tests/scenes-editor.test.mjs) cases. Use synthetic data. Test a mixed scene with battle board, roster, caption, looping video and a manual clip.
- Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:scenes`, `pnpm rust:check` and `pnpm rust:test` for the implementation. Check 390, 895, 897 and 1,400 px widths, portrait and landscape, keyboard and touch. Compare real decoded frames and approved pixels, including reveal, swap, undo and reconnect.
- **Release gate.** Repeat the [physical two-screen rehearsal](scenes.md#one-evening-at-the-table) with a browser, installed Android TV and a second GM. Disconnect one display during an edit. Confirm the other remains correct, the offline display clears at expiry, and Blank cancels pending work. Record device, build, results and any outstanding hardware checks separately.
- Update [the table guide](../playing-at-the-table.md), [encounter guide](../encounters.md) and plan index only as each capability lands. Keep proposals out of current user instructions.
