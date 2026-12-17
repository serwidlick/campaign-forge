# Visual cues for scenes

> **17 December 2026** · The [shared overlay delivery plan](shared-visual-overlay.md) supersedes this plan’s playback limits, layer editor and older-client support. See the [current cue model](../scene-effects.md#group-scene-cues) for how Together groups combine effects.

**Implemented through phase 4 · 16 December 2026 · [Roadmap items 20 and 21](../../ROADMAP.md#playing-together)**

The [GM walkthrough](../playing-at-the-table.md#prepare-and-use-visual-cues) covers authoring, private trials, supported triggers, sustained weather and Now playing. The two-browser walkthroughs run on loopback. Physical Wi-Fi and Android TV measurements remain outstanding.

The [developer guide](../scene-effects.md) covers how to extend the shared preset catalogue, settings, rendering and built-in audio.

Give the GM a row of prepared visual effects in **Now playing**. One press shows something briefly over the current picture. It clears itself, the scene stays in place and the soundtrack keeps playing. A GM can do this while preparing a different scene, running an encounter or using a remote GM browser.

## At the table

The party approaches a lighthouse. Both TVs show Beacon Isle Paths. Only Screen 1 plays the waves. The GM has the next scene open privately.

| GM action                  | What players see and hear                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Press **Enter West Light** | Both TVs show the title “West Light” for four seconds. Waves continue on Screen 1.              |
| Press **Watch the cliff**  | A gold ring highlights a fixed spot on the current picture. The GM's button name stays private. |
| Press **Clear visual**     | The ring disappears immediately. The map, timer, music and private draft are unchanged.         |
| Later, press **Bell toll** | A bell symbol appears on both TVs and the linked sound plays once on Screen 1.                  |
| Choose **Show next**       | The old cue cannot follow the players into the next scene, even if it uses the same map.        |

Use a **visual cue** for a temporary effect, **Ping** for a spontaneous point, a **layer** for a lasting part of the layout and the **Queue** to change scenes. All five actions are available. Clearing the visual leaves a sound already in progress alone.

## Where the controls go

### Prepare privately

Use the collapsible **Visual cues** section beside **Layers** in the existing Scene inspector. **Copy from…** imports a visual from another saved scene with a fresh ID and no sound or automatic trigger. The section shows an ordered list with **Add cue**, duplicate, reorder and remove. Selecting a cue temporarily replaces the layer properties with its settings. **Back to layers** restores the previous layer selection and canvas zoom.

```text
Scene inspector                       Now playing
▾ Visual cues · 3                     Cues                    Screens 1 + 2
  Enter West Light       Title        Visuals
  Watch the cliff        Focus        [ Enter West Light ]  [ Watch the cliff ]
  Danger                 Edge         [ Danger ]
  + Add cue                           Active · Danger · 2s    [ Clear visual ]

  GM name        Enter West Light     Sounds                  Alt+1–9
  Player text    West Light           [ Bell toll ]           [ Door creak ]
  Position       Lower centre
  Duration       4 seconds
  [ Try here ]   [ Done ]
```

- **Try here** plays on the GM canvas and auditions a linked sound locally once, even when previewing several display sizes. In the first release, disable authoring and local trials during **Edit live**. A GM can still trigger saved effects from Now playing. Moving a cue uses the existing canvas coordinates and one undo step per drag. Outside placement mode the overlay ignores map gestures.
- **Save scene** stores definitions. **Preview** lists the prepared effects privately, with **Try here** for each. **Show** makes that version available to the GM. It does not fire a manual cue. Saving a newer draft leaves the current buttons and player text alone until the scene is shown again.
- Use one explicit **Player text** field. Never fill it from the GM label, notes, linked page or current turn. Show exactly what will appear, including wrapping and clipping, before saving.

### Trigger during play

Use the **Cues and screens** area in [Now playing](../../src/features/table/NowPlaying.tsx). Put **Visuals** above **Sounds**, hide empty sections and keep **Screens** reachable. Render visuals even when there is no mixer. On compact screens use a disclosure with the active effect and **Clear visual** always visible. Reserve space for status so a countdown cannot move a button under the GM's finger.

Extend the **Playing scene** picker to list each confirmed presentation, including still maps with no audio. If two TVs independently show the same map, display **West Light · Screen 1** and **West Light · Screen 2** separately and require a choice. A jointly presented map gets one entry. Default to its whole audience and offer a single TV within it. Confirm the choice again if the group changes.

Show the destination on the controls. Keep the editor’s own screen selection unchanged. Keep **Blank all** available and preserve **Alt+1–9** for existing sounds.

One click sends a prepared effect. Show **Sending**, then the confirmed screens and remaining time, or identify a missing acknowledgement. A retry of the same request cannot restart it. “Clear sent” confirms host acceptance. The TV acknowledges an effect separately after painting it. During playback the whole timed cue button stops the effect and shows the countdown. A different cue replaces the active visual on the addressed TVs. Clearing ends that visual and its linked sound, leaving other audio, the pointer, drawings and timers alone. Show the destination for each separate start when TVs differ. Keep stop controls available when the section is collapsed.

## First release

Start with three built-in presets and one active visual per TV. The defaults still need testing on physical displays.

| Preset | Settings                                                                                                                | Reduced motion           |
| ------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Title  | One or two lines of plain text, up to 100 characters. Top, middle or bottom. Contrast backing and a short fade.         | Static title             |
| Focus  | One ring with a centre and radius on the fitted scene canvas. Use the existing colour picker and a single gentle pulse. | Static outline           |
| Edge   | A coloured edge and a built-in symbol, such as a bell or exclamation mark. Keep the centre unobstructed.                | Static border and symbol |

Offer **2 s**, **4 s**, **8 s** and a custom duration of 1–30 seconds. Limit a scene to 12 cues initially. No strobing, external URLs, scripts, custom CSS or new media decoder. Short effects expire on host time even if audio is paused. Anchor to the fitted scene rectangle, excluding letterbox bars. A focus ring is fixed to the picture. If the map moves, clear the ring. Use a [map highlight](#cards-map-highlights-and-weather) to locate a specific feature each time the GM triggers the cue.

## Delivery plan

### 1. Prove the complete path with one focus ring

Build a developer fixture with a predefined ring on a still map. Trigger and clear it from Now playing without opening **Edit live**, starting an audio track, regenerating the scene image or writing to disk. Exercise the same path from an authorised remote GM.

- **Identify the actual presentation.** Extend [screen state](../../src-tauri/src/table/server/screen.rs) with a host-issued identifier shared by recipients of one committed Show, including stills. A later Show gets a new identifier. Preserve it across ordinary redraws of that presentation. A live edit on one member of a joint presentation splits that display into a new presentation. Re-select the changed group and scope mixer actions to the remaining speakers. Keep per-screen picture revisions for stale-command checks. Two independent Shows of the same scene are different audiences. Reuse [picture targeting](../../src/features/table/now-playing-screens.ts) and keep mixer destinations separate.
- **Check the selected TVs.** The existing [display selection](../../src-tauri/src/table/server/screen/displays.rs) uses zero for all connected TVs. A presentation can occupy two of three displays. Add an exact, host-validated target set for visual cues. Never turn that pair into an all-screen command. Validate the whole set before accepting any part.
- **Verify before sending.** Add trigger and clear commands through [the typed bridge](../../src/lib/tauri.ts) and the [screen controller](../../src/features/table/screen-controller.ts). Bind each trigger to a request ID, cue ID, presentation, host epoch, pairings, picture revisions and expected visual sequence per TV. Resolve the definition from the shown snapshot. Keep the GM-only definitions with the presentation in the host response. Reject live changes to their content or order, including omission. Trials and private draft saves leave this snapshot alone. Recheck GM authority, membership, capabilities and [confirmed foreground pictures](../../src-tauri/src/table/server/screen/live_edit.rs). Refuse new triggers during a switch, reveal or redraw. Allow an authorised clear of the matching effect throughout. Neither command starts live editing.
- **Keep transient state separate.** Each screen holds a sequence number and at most one active effect. A clear advances the sequence even when there are no pixels to draw. Bind clear to the intended occurrence so an old stop cannot cancel a newer effect. Deduplicate request IDs within a bounded window and reject stale sequences even on first delivery. The GM derives a three-second acceptance deadline from a recent host clock sample. The host checks the deadline both before source validation and at commit. A delayed request cannot undo a later clear. The [pointer channel](../../src-tauri/src/table/server/screen/pointer.rs) has its own tool lifetime and must remain independent.
- **Deliver through existing polls.** Advertise visual support independently of media support. Wake waiting receivers and include current state or a clear on the next eligible response. Send only the active public preset, permitted parameters, opaque occurrence, sequence and timing. No future buttons, GM labels, source IDs or file paths. Cue-only polls bypass media replacement and never renew the underlying frame lease. An authorised clear wakes a waiting poll even during redraw. Holding a previous image during recovery never keeps a stale overlay. Test the 1,024-byte poll request and inline frame metadata limits. Use the existing JSON fallback for oversized frame metadata.
- **Confirm paint separately.** A poll sequence means the TV received state. A visual paint receipt identifies the pairing, picture revision and visual occurrence actually drawn. Report that receipt to the GM independently of the base picture acknowledgement. Ignore late receipts after clear, expiry or replacement. Retain the last outcome per screen through normal expiry and poll more often while awaiting a receipt. The GM freezes a completed response for a short time so a later edit cannot retroactively change it.
- **Use one renderer.** Share a small renderer between private preview and [the TV client](../../src-tauri/web/screen.js). Draw above the scene and video, below the pointer and timer. Keep it non-interactive. Include any new module in the [self-contained browser response](../../src-tauri/src/table/server/screen/delivery.rs) and the [installed receiver](../../src/features/table/InstalledScreen.tsx). Use the host clock for start and expiry, including TVs without playback. Late delivery shows only the remaining time. Expired effects are skipped.

**Pass when** a manual ring works on a silent map and on a two-TV presentation with one speaker. A separate showing of the same map stays untouched. The scene revision, queue position, music playhead, draft and editor destination stay unchanged. An older receiver can still show the scene. A mixed group cannot silently drop a recipient when firing the cue.

### 2. Ship prepared cues and the GM controls

Add the three presets and editor workflow. Store ordered, scene-local definitions in `visualCues` in the existing Markdown frontmatter. Each has a stable ID, private label, preset, duration and validated preset-specific fields. Save coordinates as canvas fractions. Keep active effects, delivery IDs, screen choices and countdowns in host memory only.

Extend the [scene model](../../src/features/scenes/model.ts), [Rust storage](../../src-tauri/src/storage/scenes.rs) and editor capability negotiation together. The first visual cue promotes the draft to version 5, including unsaved previews. Require visualCuesV1 support for writes, deletes and restores. Omit paged handout fallback for cue scenes. Prevent edits from downgrading it, preserve unknown nested fields by cue ID and test deleting the last cue. Older editors must refuse unsupported writes. Older TVs may still display the underlying picture.

Include definitions in draft equality, undo, redo, save conflicts, backup, restore and preview approval. Exclude them from the base picture comparison. Fresh duplicates and variants need new cue IDs and remapped internal references. Never copy private text into a layout template. Resolve active buttons from the approved presentation, including live copies, instead of reading the newest library draft.

**Pass when** a GM can prepare, save, reopen, privately test, present, trigger, replace and clear all three effects with mouse, keyboard and touch. No visual starts when browsing, saving, reconnecting or leaving the dialog. Closing the dialog lets an already running effect finish on schedule.

### 3. Pair a visual with a sound

Offer **Play sound with this cue**. Link an existing manual audio cue by track ID or create and link a built-in track in one edit. Require one play, zero delay, no automatic trigger and no video so both effects can start together. **Include linked sounds** lets a GM explicitly run a visual alone even if a linked action fails during validation. A GM can trigger the combined action once from Visuals. The original sound button and shortcut still play sound alone. Clearing, replacing or timing out the visual stops its own sound, including during a mix pause. Keep volume, speaker routing, mute, ducking and overlap in the [existing mixer](scene-media.md#independent-audio-groups).

Have the host validate both parts before scheduling one shared start. Use the existing audio scheduler and send the visual to the picture audience. Only sound the intersection of the selected visual destinations and the track’s approved speakers. If that set is empty, offer **Play visual only**. Make the same offer with a reason if the track is missing, paused, unavailable or already automated. Clear visual leaves a started sound alone. **Blank** stops both on the addressed screens.

**Pass when** a bell appears on two TVs and sounds once on one speaker, including a retried command. Triggering the bell only on silent Screen 2 must never sound Screen 1. Reordering, duplicating and deleting tracks cannot redirect the sound by name.

### 4. Add optional triggers and richer content

The automatic triggers below are implemented. Each waits for the matching TV to confirm the new picture. An unconfirmed trigger expires after five seconds.

- **On Show** runs once after a successful presentation is confirmed. **Public turn change** uses the [existing public turn comparison](../../src-tauri/src/table/server/screen/renewal.rs). Hidden turns, label edits, redraws and reconnects cannot fire it. Keep trigger ownership on one action to avoid double sounds. A manual effect takes priority over an automatic one. Drop a missed trigger.

#### Cards, map highlights and weather

Cards, map highlights and original rain and mist use scene version 6 and require `visualCuesV2` on the GM editor. Thunder and explicit weather strength require version 7 and `visualCuesV3`. Waves requires version 8, `visualCuesV4` and a display reporting `weatherVersion` 8 or later. Each TV advertises support independently. An older TV can still show the base picture and any supported effects. A mixed group cannot start a cue that would miss one of its screens.

- **Image and portrait cards** use the [public scene projection](../../src-tauri/src/table/share/scene/visual.rs). Store a source ID and position. Bind the source approvals to Preview and Show separately from the base picture. Recheck the active card at trigger and delivery. Only addressed displays receive the bounded PNG. Revoking an import clears its card while leaving unrelated layers and sound alone.
- **Map highlights** store the layer, map and feature IDs. Resolve a visible anchor using the shared public map and current camera at each manual trigger. A hidden, fogged, missing, obscured or ambiguous feature produces no highlight. The TV receives only the public ring. Panning or zooming repositions the ring without restarting its clock. An offscreen ring can return before its deadline. **Reveal live** remains a separate authorised picture change in Layers.
- **Rain, rolling fog, thunder and waves** have independent strength settings from 1% to 100%, defaulting to 50%. They can run together behind a foreground cue in Preview and on updated TVs. A second cue of the same kind replaces that layer. Timed weather and **Keep on** both play an optional linked sound once. Stopping the layer ends any remaining sound. The **Keep on** button changes to **Off** for that layer. **Off** and **Stop all weather** leave the foreground alone. Weather continues through map camera moves and clears on picture replacement or loss. It respects reduced motion.
- **Thunder** lights the fitted scene once per strike. The flash follows the cue strength and can be disabled separately. Reduced motion shows a static bolt without a flash.
- Each TV reports a weather sequence and the painted layer sequences. The host sends a bounded snapshot with a start time and optional end time per layer. A retained layer keeps its existing animation when another starts, expires or stops. Older GM apps and displays keep the single-layer controls.

## Release checks

| Scenario                                                               | Required result                                                                                                                                                  |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Blank, replacement or loss of approval during a cue                    | Clear immediately. A delayed trigger, image decode or animation callback cannot restore it.                                                                      |
| Wi-Fi loss, hidden app, expired picture lease or re-pairing            | Remove the effect locally on loss or expiry. Resume from the current sequence without replaying old events. A cue never extends picture approval.                |
| Two GMs, rapid clicks, stale clear and a delayed receipt               | The host orders accepted operations. Show status per TV. No duplicate sound or clearing a newer cue.                                                             |
| Clear during redraw or pending switch                                  | The matching visual clears. An old trigger, clear or paint receipt cannot affect the next occurrence.                                                            |
| Same still shown independently on TVs 1 and 2, unrelated scene on TV 3 | Select either still by TV. Then show the still jointly on all three and replace only TV 3. A cue for the remaining pair never reaches TV 3.                      |
| Screen 2 lacks support or is switching pictures                        | Refuse the group before starting. Offer an explicit supported target. If delivery fails after acceptance, report partial delivery and never retry automatically. |
| Private draft, map pan, public turn update and A–B–A playlist          | No draft content leaks. Map pans keep active effects and deadlines. Replacements clear them. Each Show has independent approvals.                                |
| 390 px GM view, desktop, portrait TV, 720p and 1080p                   | Labels fit, timer stays reachable, ring lands at the same canvas point, reduced motion is static and Blank remains accessible.                                   |

[Host ordering and projection tests](../../src-tauri/src/table/server/screen/visual/control/tests.rs), [receiver timing tests](../../tests/table-screen.test.mjs), [editor and control checks](../../tests/browser/scene-visuals.mjs) and [two-display checks](../../tests/browser/visual-cues.mjs) cover the main paths. On a browser TV and Android TV, record click-to-first-paint, skew between displays, dropped frames and sound interruptions over 30 triggers. Proposed LAN targets are 95% painted within 500 ms and 95% of paired starts within 100 ms of each other. Treat these as targets until measured. Require zero unintended shows, stale replays or audio restarts.

### Local measurements · 16 December 2026

Two browser displays and the host ran on one Windows machine. Each run sent 30 weather cues. The test estimates paint time using the first animation frame after the browser inserts the effect. Physical display latency and Wi-Fi remain unmeasured.

| Picture                      | Dispatch to frame, p95 | Gap between displays, p95 | Frame intervals over 34 ms |
| ---------------------------- | ---------------------- | ------------------------- | -------------------------- |
| Still                        | 112 ms                 | 1 ms                      | 2 of 486                   |
| Video with sound on Screen 1 | 115 ms                 | 30 ms                     | 4 of 469                   |

During the video run, each browser dropped 4 of 224 video frames. The soundtrack continued without interruption.
