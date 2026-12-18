# Scenes from preparation to play

**Workflow update · Device checks open · 16 December 2026 · [Roadmap items 20 and 21](../../ROADMAP.md#playing-together)**

A GM should be able to prepare the next scene while two displays show different pictures, change one display deliberately and recover the previous layout if a connection fails. Start with the risk of losing the only unsaved copy. Keep the existing editor and host.

## Implementation and verification

Follow the [table guide](../playing-at-the-table.md#prepare-and-switch-scenes) for the GM controls. The sections below preserve the acceptance scenarios and dependencies. Checkboxes are for the manual release walkthrough. Automated coverage uses synthetic campaigns.

| Phase             | What changed                                                                                                                                                                     | How to check                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Reliability    | Live drafts require a confirmed copy. Recovery is separate from broadcasting. Caption entry, slot placement, source checks, undo and numeric bounds protect the current picture. | [Controller tests](../../tests/live-scenes.test.mjs), [host scenarios](../../src-tauri/src/table/server/live/tests/screens/pictures.rs) and [browser interactions](../../tests/browser/scenes.mjs). |
| 2. Editor         | On-demand thumbnails, responsive workspace, multi-selection, independent map locks, favourites, templates, collections and recoverable deletion.                                 | [Editor tests](../../tests/scenes-editor.test.mjs), [storage tests](../../src-tauri/src/storage/scenes/tests.rs) and the browser suite at 390, 895, 897 and 1400 pixels.                            |
| 3. Scene queue    | Private play order and named playlists, repeated cues, GM notes, beat links, repair and per-display status.                                                                      | Run the [playlist walkthrough](../playing-at-the-table.md#run-a-session) and [browser checks](../../tests/browser/queue-isolation.mjs) for repeated cues and independent destinations.              |
| 4. Performance    | Bounded decoded-image cache, one outstanding edit, smaller frames during eligible pans and a full-size final picture.                                                            | [Measurements and reproduction](scene-performance.md) for one, two and eight loopback receivers.                                                                                                    |
| 5. Tabletop tools | Variants, camera bookmarks, reveals, temporary marks, timers, opt-in [turn order](../encounters.md#turn-order-on-a-tv) and [fog of war](map-fog-of-war.md).                      | [Fog editor checks](../../tests/browser/maps.mjs) and [two-display tests](../../src-tauri/src/table/server/live/tests/screens/pictures/fog.rs).                                                     |
| 6. Presentation   | Character introductions, borders and text positioning, optional fade from black on Show, cuts for reduced motion and explicit paged text.                                        | Check the [TV receiver](../../src-tauri/web/screen.js) with mixed capabilities and interrupt Show with Blank.                                                                                       |

Run `pnpm test:scenes` with Edge or Chrome for the editor and fog checks. Set `SCENE_BROWSER` for another Chromium executable. The suite exercises mouse, keyboard and touch, a 103-scene library, placement at the 16-layer limit and a narrow Inspector with 370 pixels of available height.

For the [two-browser walkthrough](../../tests/browser/displays.mjs), run `pnpm rust:test browser_display_walkthrough -- --ignored --nocapture`. On 14 December 2026 the Windows host and two headless Edge pages passed on loopback using a temporary campaign. The 1280 × 720 receiver faded in a red map area. The 720 × 1280 reduced-motion receiver showed a covered area, then blue after Apply. Both confirmed a shared live pan. Disconnecting the first browser after decode and sending Blank cancelled the next edit. It reconnected blank while the second kept its picture. Blank all cleared both.

The [two-TV LAN walkthrough](screen-mode.md#delivery-and-acceptance), installed Android TV, real Wi-Fi loss during a drag and physical latency still need device testing. Palette integration, public file exports, tactical tokens and time-based media are separate projects.

## Starting point

[Development at `593203c`](https://github.com/serwidlick/campaign-forge/commit/593203cca342d85158ebf76f957a3f346cfc9948) identifies itself as 0.7.0. [Scenes](scenes.md) covers the existing builder, Markdown storage, Arrange and Interact, map navigation, preview and live swaps. [Screen mode](screen-mode.md) covers pairing up to eight displays, one or all destinations, paged text, acknowledgements and blanking. Its device checks are still open.

The 14 December review used the editor with sample content and simulated receivers. It reproduced a draft protection gap, a third layer after dropping onto a two-slot template, and an empty live text tile covering 36% of the canvas. At 390 px wide, adding that text hid the canvas. The 285 passing frontend tests at the time did not catch these cases. Physical TV latency has not been measured.

These phases extend the [original delivery milestones](scenes.md#delivery-and-acceptance). The starting point records the original review before implementation.

| Phase                                        | Outcome for the GM                                       | Dependency                                                     |
| -------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------- |
| [1. Reliability](#phase-1-reliability)       | Keep the only copy and prevent unintended live edits.    | Start here.                                                    |
| [2. Editor](#phase-2-editor)                 | Compose and recover layouts with fewer surprises.        | Use Phase 1 draft and history rules.                           |
| [3. Scene queue](#phase-3-scene-queue)       | Prepare a sequence and control each display during play. | Requires Phase 1. Can start alongside Phase 2.                 |
| [4. Performance](#phase-4-performance)       | See responsive edits and know when each TV catches up.   | Measure early. Optimise after Phase 1 protects correctness.    |
| [5. Tabletop tools](#phase-5-tabletop-tools) | Reveal information deliberately as the party explores.   | Use Phase 3 cues. Protected maps have a separate prerequisite. |
| [6. Presentation](#phase-6-presentation)     | Add optional polish on compatible screens.               | Requires measured performance and reliable interruption.       |

## Rules across phases

- **Library** and **Queue** share the editor. Opening a scene is private. **Now playing** presents saved cues with **Show next**. The [Now playing controls](now-playing-controls.md) own the running Show. **Open TV copy** retrieves the confirmed layout for private editing. Keep pairing and replacement in **Manage screens**.
- Distinguish the saved file, the private draft, the preview for a specific audience and the last picture each TV confirmed. Saving does not publish. A display is confirmed only when the host accepts that TV's paint receipt for the current revision. Host approval after decode is a separate step. A timeout or reconnect does not imply success.
- Use the [public content rules](README.md#public-content-rules) for every output, including thumbnails. Retain host-side authorisation, fresh source checks and flattened public pixels or approved paged text. A preview for one TV cannot authorise another audience. Never send scene records, GM notes, hidden layers, source paths or reusable approvals to receivers.
- Follow [screen recovery](screen-mode.md#failure-and-recovery). **Blank** and **Blank all** interrupt pending work without waiting for a save, animation or dialog. Invalidate stale replies, hide the pointer and distinguish unconfirmed clearing from confirmed blank. Revocation or expiry clears affected content even if that was the only copy. Keep an emergency action inside modal prompts where the background is inert. Test touch and keyboard blanking during a pending Show, caption entry and a last-copy warning. It must never approve a change or discard the private draft.
- Keep campaign data in visible, private campaign files. Use [Rust storage](../../src-tauri/src/storage/scenes.rs), the [typed bridge](../../src/lib/tauri.ts) and authorised host commands for remote GMs. Link by stable IDs, check revisions, preserve unknown fields and GM-authored Markdown. Test backup and reopen for any new record. No implicit migration on read.

### Files and older clients

Keep current version 1 scenes readable with their existing defaults. If a feature changes how a layout renders or edits, use a version that older readers will refuse, advertise the capability to remote GMs and reject unsupported writes. Never downgrade a file to make an edit succeed. Test both old GM with new host and new GM with old host, including attempted saves. Verify that unsupported files remain byte-for-byte intact.

Private records live under `scenes/`, outside the player element index. Use versioned Markdown with stable IDs and revision checks for new playlists and templates. Verify the [scene reader](../../src-tauri/src/storage/scenes.rs) still lists only active layouts, file changes notify GMs, and the [private backup](../../src-tauri/src/storage/backup.rs) restores the new records. Test shared sessions, player search, exports and receiver payloads for leaked names, IDs and notes.

## Phase 1. Reliability

Deliver the following as small fixes. Reproduce each failure before changing the code and retain the regression test.

### 1A. Protect the last live copy

The original [controller](../../src/features/table/screen-controller.ts) could count a TV still receiving a frame as a recoverable copy. The host only permits recovery after the TV confirms paint. Use the same definition when protecting a private editor draft. Temporary changes in Now playing never require a save decision.

- Match the hosting session and the confirmed display revision on the original target, or an identical unsaved variant on a confirmed spare. Require a connected display reporting `showing`. A scene ID, a `sending` status or a stale receipt is insufficient.
- Apply the [leave guard](../../src/features/scenes/use-scenes.ts) even when the editor considers a live-only draft clean. Check again after a save decision and immediately before replacing it on close, library or cue navigation, and on a delayed **Open TV copy** reply. On stale status, failed save or an unconfirmed last copy, retain the draft and offer **Save as new scene** or **Stay**. Do not interrupt ordinary in-flight edits with navigation prompts.

**Acceptance.** Exercise [live entry tests](../../tests/live-scenes.test.mjs) and [host tests](../../src-tauri/src/table/server/live/tests/screens/pictures.rs). TV 1 holds the only unsaved copy. Delay opening TV 2 and vary the state at the moment the reply arrives.

| What happens to the original                          | Expected result                                             |
| ----------------------------------------------------- | ----------------------------------------------------------- |
| TV 1 still confirms the same picture.                 | Open TV 2 without an extra prompt.                          |
| TV 1 is reconnecting or sending.                      | Keep the local draft and offer to save it.                  |
| TV 1 disappears. TV 3 is receiving the same variant.  | Keep the draft, even if that paint later fails.             |
| TV 1 disappears. TV 3 has confirmed the same variant. | Allow the switch while TV 3 still holds a recoverable copy. |

Repeat with close and library navigation, a private save, a group change and another GM blanking the display. Never allow a failed save to dismiss the draft.

### 1B. Make new content deliberate

- In the [item picker](../../src/features/scenes/SceneItems.tsx), compose a new caption privately. **Add** inserts one complete, non-empty layer. **Cancel** sends nothing. Preserve instant editing of existing live captions. Double-click text to edit it and keep **Swap item** explicit. A temporary empty field must not publish a solid box or erase a caption. Use explicit hide or remove to clear it.
- In the [canvas](../../src/features/scenes/SceneCanvas.tsx) and [placement logic](../../src/features/scenes/ScenesPanel.tsx), highlight compatible empty slots. A drop fills the topmost eligible slot, preserving its ID, order, frame and background. Respect hidden and locked layers. Reject an incompatible slot with a useful explanation. At 16 layers keep [source dragging](../../src/features/scenes/SceneLibrary.tsx) enabled for slot fills and reject only additions on free space. Offer the same operation by keyboard and touch.
- **Acceptance.** Over a full-screen picture, begin, cancel and then add a caption. Assert no empty outgoing frame and exactly one insertion. Fill both slots of **Map + side panel** by drag and by click. Verify two layers, one undo per placement, a valid preview and a successful replacement at the limit.

### 1C. Explain what can be shown

- In the editor, allow incomplete drafts. Separate visible blockers, handouts that need whole-body approval and hidden reminders. Name each affected layer privately and offer **Relink**, **Hide** or **Remove**.
- Block invalid changes before publishing. Keep private preparation available. Use **Preview** then **Show** when a visible handout requires whole-body review.
- Use `readLive` to retrieve a copy privately and `editLive` to authorise a picture change in Now playing. Expose a GM-only reason tied to the confirmed frame, recheck eligibility on the [host](../../src-tauri/src/table/server/screen.rs) at entry and on updates, and allow authorised read-only retrieval for **Save as new scene** without granting a live update token. With an older host, use an existing authorised recovery route if safe, keep unknown eligibility out of presentation controls and explain any upgrade requirement.
- **Acceptance.** Try an unavailable portrait, an unapproved picture and a handout without a public section. A cancelled or locally rejected operation leaves the live link intact. Revoke permission after the picker opens and verify the host refuses publication, clears affected output and retains the private draft. Present a map with a whole-body handout, reopen on a second authorised GM and check that the restriction is explained and the confirmed copy can still be saved privately.

### 1D. Make edits reversible

- Coalesce typing bursts and continuous numeric or pointer gestures into single undo steps in the [draft model](../../src/features/scenes/model.ts). End a step on blur, pause, selection change or a different operation. Undoing removal restores selection. Keep the 80-step bound and existing save boundaries. Coalescing must not slow live rendering.
- Validate dimensions before applying them. Show the allowed range. Invalid intermediate input must not change the preview, save a different value or send a frame.
- **Acceptance.** Type 90 characters continuously, undo the burst and then undo the preceding move. Redo both. At 70% left, enter 80% width and press Ctrl+S or Cmd+S. Explain the 30% maximum and require correction before saving. Check keyboard movement, focus and live updates on both sides of the correction.

### 1E. Share display status

Give Library and Queue one GM-only status model. Derive it from the [controller](../../src/features/table/screen-controller.ts) and [per-display summaries](../../src-tauri/src/table/server/screen.rs). Key each result by hosting session, paired destination and revision. Keep the last confirmed picture distinct from the proposed change. Do not infer a saved match from the scene ID alone.

**Acceptance.** Present the same scene on two displays, edit only one and save a different private revision. Show the correct saved or live-only state on each TV's row. While a new picture is sending, keep the last confirmation visible. Pairing another device in the same numbered slot must discard the old receipt.

## Phase 2. Editor

Start with visibility and recovery. Ship larger editing tools independently.

1. **Library and canvas.** Render small public thumbnails on demand for saved layouts. Reuse the approved renderer with at most one background thumbnail job. Give interactive and live work priority, cancel stale jobs and measure that scrolling never exhausts both host render slots. Show a neutral placeholder for unavailable sources, clear stale thumbnails on permission or file changes and keep generated previews out of campaign files. Keep search, add favourites and collections, and distinguish saved layouts from live variants by destination.
2. **Workspace.** Keep a scaled canvas above a collapsible phone inspector while typing. Keep the target name, **Open TV copy** and **Blank** within reach even with the keyboard open. On desktop, centre the canvas, show controls for the selection and add workspace zoom and fit independent of map zoom. Move destructive actions into clearly labelled library or property controls. Retain keyboard equivalents and visible focus.
3. **Placement.** Add snapping, alignment guides, multi-select and group transforms. Start with temporary multi-selection. Persist reusable groups only after defining compatible storage and round-trip tests. Move a group as one undo step without moving locked members or breaking bounds and stacking. Provide separate controls for locking a map frame and allowing pan, zoom and linked navigation. Existing locked maps remain fully locked until the GM opts in.
4. **Reuse.** Store templates under `scenes/templates/`. Copy layout, frame style and slot type only. Instantiation creates fresh scene and layer IDs. Leave out source IDs, text, links, private notes, display assignments and approvals. Show which fields will be omitted and leave the original intact.

### Recover deleted scenes

- Implement a dedicated `scenes/.trash/` handler. The [element trash](../../src-tauri/src/storage/trash.rs) restores into a different index. Move the exact Markdown file without overwriting another entry. Restore its original IDs, refuse collisions and show missing media as repairable slots. Trash keeps the references without copying source files. [Media storage](../../src-tauri/src/storage/scenes/mix.rs) protects referenced clips and cuts from deletion while a scene is recoverable.
- Trash protects only the disk revision. Before deletion identify unsaved private edits and every distinct last live copy affected. Offer **Save as new scene**, **Discard** or **Stay** for each. A failed save or changed set cancels deletion.
- The [host](../../src-tauri/src/table/server/screen/media.rs) reserves the confirmed revisions until the disk operation succeeds. Revalidate the file revision, GM authority and confirmed variants before committing the move. Reserve the affected revisions during the move so a racing update cannot reinstall a deleted layout. Never hold a display lock during disk I/O or block emergency clearing. Do not clear just because deletion started. On failure release the reservation and keep the file, draft and still-authorised copies recoverable. Never restore revoked output. On success clear affected screens, invalidate previews and leave playlist entries repairable. Restoring a scene never republishes it.

**Acceptance.** Exercise the following with keyboard, touch and pointer where applicable.

- [ ] Compare the canvas at 390 px, either side of the 56 rem layout breakpoint and desktop width. Test preview, return, no selected screen and a connection failure. Zooming the workspace never changes the public framing.
- [ ] Scroll a large library during a pending preview. Revoke an image and check both the thumbnail and affected TV. Unrelated screens keep their pictures.
- [ ] Move a mixed locked and unlocked selection and undo once. Pan a frame-locked map without moving its rectangle. Reopen an older locked map and verify it cannot be manipulated.
- [ ] Reopen a backup containing a template and a trashed scene after a rename. Instantiate the template twice with fresh IDs. Restore the scene. Repeat with two live variants, a concurrent GM edit after confirmation, missing media, an ID collision and a failed move. Keep the original recoverable in every failure case.

## Phase 3. Scene queue

A GM prepares **Hill road**, **Last ferry** and **Sealed note**. The projector shows the road while the table TV shows a live variant. The GM selects the ferry, writes a caption and shows it only on the projector. The table TV keeps its variant until the GM explicitly replaces it.

### Private queue and display controls

Store playlists under `scenes/playlists/` with optional session and beat IDs. Never add private cue metadata to shared session fields. The [session reader](../../src/features/sessions/session-model.ts) can generate temporary IDs for older beats. Save stable beat IDs before linking. If that save fails, leave the cue unlinked. Renaming a scene preserves links, and a deleted scene or beat must never resolve by title.

- Offer **Queue** alongside **Library** in Scenes. Support the existing play order, named playlists, drag ordering, repeat appearances and optional [session beat](../sessions-and-journals.md) links. Give each occurrence its own ID and reference scenes by ID. Keep the global library order independent. Missing entries remain visible for repair.
- Show named **Open previous** and **Open next** cues, a private preview, readiness issues and a short GM note. Disable navigation at either end. Library filters do not change the queue. Stop at a broken cue with **Repair** or **Skip**. Navigation, search, [palette](command-palette.md) actions and beat links never publish. Apply **Save**, **Discard** or **Stay** before changing a dirty draft. Load the destination successfully before discarding anything.
- Show each screen's name or number, confirmed scene, saved or live-only state, pending update and last acknowledgement. Use text as well as colour. Support one TV or all paired TVs. Keep the target visible in **Now playing**, with explicit sending, confirmed and disconnected states.
- **Now playing** follows the chosen playing group. **Show previous**, **Show next** and row actions send only saved scenes after the host checks them. **Up next** and **Open in editor** stay private. The narrow layout provides the full queue on demand.
- Keep the selected playlist and separate private and per-screen cue IDs in memory across GM pages. Resolve notes by occurrence ID, even when two cues reference the same scene. Clear this state on campaign change. A live map gesture or quick show leaves the editor’s destination and safety bar alone.
- Before presenting another cue, cancel pending picture changes and hide the pointer. Do this even for consecutive cues with the same scene ID. Treat an in-flight frame as unconfirmed until reconciled. On timeout keep unsent edits private and dirty. Block delivery to uncertain targets until status is fresh and the GM approves again.
- Changing the draft, a source, a destination or its membership invalidates review. Use **Show** for the exact reviewed targets and offer to preserve a last copy before replacement. Never resume live publication implicitly.

### Acceptance walkthrough

Run the ferry example on the desktop and from an authorised remote GM.

- [ ] Reorder the playlist with repeated entries, rename a scene and remove a dependency. Private navigation never sends a Show or starts a live edit.
- [ ] With the editor targeting Screen 1, advance both screens from Now playing and move a live map. Confirm **Blank 1** still addresses Screen 1. Switch the playing group during an unsaved-copy warning and verify that a new decision is required.
- [ ] Show the third cue of an A–B–A playlist. Leave Scenes, open Now playing from another page and check the final cue and its private notes. Repeat on a narrow display.
- [ ] Repeat a media cue on two TVs with audio routed to just one. Check that both TVs keep the new queue position and that the mixer controls the new playback after buffering.
- [ ] Pair a new device between Preview and Show, replace a device in the same slot and drop one group acknowledgement. Verify results per screen. Retry requires a fresh preview and sends nothing to unselected TVs.
- [ ] Try a single clue on a text-only TV and an unsupported picture on a mixed group. Only the approved pages reach the text-only display.
- [ ] Close Now playing mid-drag, stage a change, let the pending receipt time out and try to leave. Verify the save prompt, private reopening and rejection of late receipts and delayed screen reads.
- [ ] Take a TV offline. The desktop GM and a remote GM still connected to the host can save and preview privately. Disconnect the remote GM from the host instead. Retain the unsent draft in memory while the editor remains open, warn before closing and mark host save and preview unavailable. Recheck authority and file revision after reconnection. Do not replay pending sends.

## Phase 4. Performance

Measure before changing transport. Keep one live update in flight, the latest pending draft and a separate pointer channel. The [movement rules](../../src-tauri/src/table/share/scene/geometry.rs) already restrict interpolation when a map has overlays.

1. Record a baseline before optimisation and repeat on each candidate with the same campaign, host, network, screen sizes and builds. Exercise one, two and eight receivers. For each configuration run three 30-second pans with a final stop and 20 discrete swaps. Label simulated runs separately. Include a simple caption, a large image, plain and annotated map pans, swaps and one deliberately slow receiver.
2. Report median and p95 local input-to-paint, host send-to-acknowledgement for each display and remote GM input-to-confirmation. Measure each interval on one monotonic clock. Separate rendering, encoding and waiting. Record time to settle after release, coalesced edits, missed confirmations, bytes, full scans, CPU and peak memory. Use local, anonymised measurements without campaign content.
3. Try deduplicating identical simultaneous reads and caching bounded, decoded assets in host memory. Key by campaign and verified content, evict on source change, revocation or campaign switch and retain independent permission checks before delivery and renewal.
4. Only if measurements justify it, try lower-resolution motion frames followed by a full-quality final frame. Reauthorise each motion and final frame with its own revision. Count the movement as settled only after the final paint receipt. A later Blank or change cancels any delayed final frame. Restrict interpolation to approved public pixels. Fall back to a complete authorised frame on overlap, annotation, clipping, audience or receiver incompatibility. Keep existing receivers working without a protocol upgrade.

**Acceptance.** Record before-and-after results with fixture sizes and repetitions. Adopt an optimisation only if it improves the targeted measure beyond run-to-run variation without degrading the final image, local editing or recovery. Compare final pixels to the standard render. Repeat with changed artwork, late delivery, reduced motion, missing acknowledgements and **Blank**. Reject any change that allows stale or private pixels to return.

## Phase 5. Tabletop tools

- **Cues and navigation.** Start with camera bookmarks tied to a map ID and image revision, scene variants and explicit reveals of approved layers. Open changes privately in Scenes. A live reveal must pass the same source checks as a swap. Never reopen a hidden layer on a receiver without a fresh authorised render.
- **Temporary visual cues.** [Prepared visuals](scene-visual-cues.md) run from Now playing on a selected presentation, including silent still scenes. The visual expires independently of pointer tools and leaves the scene and soundtrack running. [Preparing cues and linking sound](../playing-at-the-table.md#prepare-and-use-visual-cues) covers the GM controls.
- **Table information.** Evaluate temporary pings and drawings, GM-controlled timers and a public initiative layer separately. Reuse the pointer's destination and expiry rules for transient marks. Define a minimal public turn order before implementation. Exclude private participants, HP, hidden effects and GM notes. Treat character tokens as a separate scope decision. Keep tactical token movement and grid combat outside the [current scope](../../ROADMAP.md#outside-the-current-scope).
- **Protected maps.** Follow [map tool separation](../../ROADMAP.md#foundations) and the [fog plan](map-fog-of-war.md#delivery-and-acceptance) first. Keep protected maps blocked on unsupported paths. Only explicit **Apply to map** can update an existing reveal under the [renewal rules](screen-mode.md#failure-and-recovery). Preserve each screen's framing and exclude unrelated private edits.

**Acceptance.** Replace a bookmarked source, hide a combatant, disconnect during a timed cue and switch screens while pointing. No stale mark or private field survives. Verify protected pixels, labels, links and file aliases on two differently framed displays and in thumbnails. Repeat with a legacy host, a failed render and a concurrent Blank.

## Phase 6. Presentation

- Keep immediate cuts as the default. Offer fades, caption placement, character introductions and reusable frame styles. Respect reduced motion.
- Use approved static pixels for older picture receivers. For a text-only destination, allow only explicit **Preview as pages** and **Show** of one eligible handout or a single plain-text clue up to 2,000 characters. Block incompatible groups without silently dropping layers or changing targets.
- Cancel transitions on Blank, disconnect, revocation or expiry. Never extend the original permission window of either frame. If the old picture expires or loses approval, remove it immediately, even mid-fade.

The [scene audio and video plan](scene-media.md) covers soundtracks, full-screen clips and looping backgrounds. Timed rotation remains a separate proposal. Each needs a local asset policy, receiver capability checks, resource limits and explicit start and stop controls before scheduling. No automatic publication on opening a campaign, joining a room or reconnecting.

**Acceptance.** Compare the same cue on a capable TV, a reduced-motion browser and an older receiver. Interrupt it during loading and mid-transition. No late callback restores a cancelled picture. If motion or media is unavailable, keep the GM informed and provide a safe static option.

## Delivery checks

- Keep each change independently reviewable. Extract presentation state from [SceneOutput](../../src/features/scenes/SceneOutput.tsx), navigation from [ScenesPanel](../../src/features/scenes/ScenesPanel.tsx) and gestures from [SceneCanvas](../../src/features/scenes/SceneCanvas.tsx) as the relevant phases need them. Preserve the existing control paths until replacement behaviour is tested.
- Extend [editor tests](../../tests/scenes-editor.test.mjs), [screen controls](../../tests/screens-management.test.mjs), live controller tests and Rust loopback tests. Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm rust:test`, `pnpm rust:check` and `pnpm rust:clippy` for implementation changes. Use `pnpm test:scenes` for real drag, focus, keyboard and narrow layouts.
- Track physical acceptance separately using the [two-TV walkthrough](screen-mode.md#delivery-and-acceptance). Record the build, devices, connection type, displayed result on each TV, recovery outcome and outstanding failures. Include an installed Android TV receiver and a browser, loss of Wi-Fi during a live drag, reconnect and an immediate Blank. Do not infer a hardware pass from a loopback test.
- Update the [table guide](../playing-at-the-table.md#prepare-and-switch-scenes), current feature plans and roadmap as each change lands. Keep proposed features out of the user instructions until available.
