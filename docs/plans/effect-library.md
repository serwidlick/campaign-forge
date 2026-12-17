# Effect library and creator

> **17 December 2026** · The [shared cue overlay](../scene-effects.md#group-scene-cues) supersedes this plan’s playback limits, layer editor and older-client support. Use [Cues](../playing-at-the-table.md#make-and-reuse-an-effect) to combine effects in a Together group.

**Implemented in the feature branch · 16 December 2026 · Builds on [visual cues](scene-visual-cues.md)**

The [GM guide](../playing-at-the-table.md#make-and-reuse-an-effect) describes the implemented controls. [Extending scene effects](../scene-effects.md) covers the renderer and data formats. This document records the original delivery plan and release checks. Physical display checks remain separate from loopback results.

A GM searches for **snow**, chooses **Snowfall** and tries it over the current map in private. They slow the flakes down, tint them gold and save **Lantern ash** to **My effects**. They add it to two scenes, then make one version heavier. Neither edit changes the other scene. At the table they press one prepared button to start the ash and **Off** to stop it. The music and other weather continue.

Build a configurable effect engine in stages. Keep the ten existing visuals, their artwork and the shared player renderer. Start by improving discovery and reuse. The first new drawing capability is a particle editor. Later, combine layers and exchange data-only packs. Imported artwork and motion need their own approval and performance work. Exclude executable plugins, downloaded code and user shaders.

**First release** covers stages 1–3. GMs can browse and save variations using existing visuals without upgrading a TV. **First original effects** arrive in stage 4. A single app update adds the particle renderer. GMs can then create any number of variations within its controls without another update.

## What a GM can do

| Action                           | Result                                                                                                                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Add cue** or **Change effect** | Open a searchable gallery with **All**, **Built-in**, **My effects**, **Favourites** and **From scenes**. Add **Packs** when import ships. Filter by category and tags. Show the source beside duplicate names. |
| Select a tile                    | Show a still, relevant controls and missing requirements. Explain unavailable choices. Offer **Try here** for one private, silent preview at a time. Stop when closed or replaced.                              |
| **Create effect**                | Start with a particle template or a blank particle layer. Edit beside the preview. Offer a name, tags and **Save as new**. Built-ins stay read-only.                                                            |
| **Save to My effects**           | Write a reusable definition to the open campaign. Updating an existing definition is explicit. Offer duplicate, rename, favourite, archive and restore. A save here never edits a scene.                        |
| **Add to scene** or **Apply**    | Make one undoable edit to a private draft. Return to the inspector for the GM button name, timing, trigger and optional sound. At the 12-cue limit, still allow browsing, saving and replacing.                 |
| **Cancel**                       | Discard the working copy, stop the trial and restore focus. Leave successful library saves intact. The scene, undo history, required format and live output stay unchanged.                                     |

Use a two-pane [scene dialog](../../src/features/scenes/SceneDialog.tsx) on desktop. On phones, open details over the results and retain the query, selection and scroll position on Back. Support keyboard navigation, touch, labelled controls, reduced motion, empty results, loading, conflict and unsupported states. Use sample artwork for stills. Never animate a grid of WebGL canvases or start audio on selection. Keep **Blank** accessible when presenting. **Now playing** continues to show buttons from the approved presentation only.

Label the layer each effect uses on its tile and live button. Two Mist variations can both be prepared. Starting one replaces the other. Show **Replaces Harbour fog** when relevant, including in private trials. Snowfall and Embers share the custom atmosphere layer. To run both together, compose them in stage 5.

## Why separate these parts

The [catalogue](../../src-tauri/visual-presets.json) is compiled into [Rust](../../src-tauri/src/storage/scenes/visual/presets.rs). A cue's `kind` selects editor defaults, allowed fields and drawing code. An unknown kind fails validation. The original **Add cue** button inserted Focus immediately. The [draft version](../../src/features/scenes/model.ts) could rise from 1 to 5 to 8 just by adding Focus and trying Waves. In the [Cues workspace](../../src/features/scenes/CueWorkspace.tsx) browsing is private until the GM adds an effect.

| Part     | Owns                                                                                                           | Example                |
| -------- | -------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Renderer | App-supplied code, typed settings, bounds, defaults, minimum capabilities, drawing and cleanup                 | Particles v1           |
| Effect   | A built-in or campaign definition with stable ID, name, tags and validated appearance                          | Lantern ash            |
| Cue      | Independent scene snapshot with its own ID, private name, duration, trigger, local bindings and optional track | Ash at the gate        |
| Playback | Host-approved occurrence, chosen displays, sequence, start, expiry, receipt and sound voice                    | Screen 2 until stopped |

Derive built-in IDs from existing keys. Use host-generated UUIDs for campaign effects. Never resolve a live cue by looking up the latest library file. **Save to My effects** copies appearance and an optional suggested duration. Exclude targeting, approval, audio, automatic triggers, private notes, player text and source IDs. Reuse one appearance in many scenes without inheriting their content.

## Delivery order and acceptance

### 1. Separate the catalogue from rendering

Keep the [existing drawing hooks](../scene-effects.md) and the current shader and CSS fallbacks. Adapt the six existing editor families behind one typed interface for settings, defaults, required inputs, private samples and minimum versions. Keep the renderer registry compiled into the app. Let many definitions refer to one renderer. Share declarative bounds between the editor, Rust and receiver. Rust remains authoritative for validation and public projection.

Keep existing `kind` values and flat fields for Focus, Title, Edge, Map highlight, Image card, Portrait card, Rain, Mist, Thunder and Waves. Keep omitted weather strength omitted. Do not rewrite old scenes on open. A new variation that uses existing fields needs only a definition. A new drawing primitive needs implementation, compatibility checks, fallback and tests. Update the [extension guide](../scene-effects.md) with both examples.

**Pass when** versions 5–8 round-trip with their original defaults, IDs and unknown metadata. Verify all ten visuals, including waves and spray from alternate edges, flash controls, static drawings and slow-device fallback. Add a second rain preset in a fixture without adding a public kind, renderer or version.

### 2. Ship the browser with built-ins and saved scene cues

Replace the type dropdown and **Copy from…** picker with one browser. Start with **All**, **Built-in** and **From scenes**. Keep a disposable draft outside [scene history](../../src/features/scenes/use-visual-cues.tsx). Disable Add and Apply during [live editing](../../src-tauri/src/table/server/screen.rs). Recheck the destination scene, cue ID, revision and draft when applying.

Validate appearance separately from a playable cue. A saved Title style can omit text. To apply it, collect the player text in the dialog. Likewise collect artwork or a visible map feature before applying a card or highlight. Use sample content only for labelled examples. For a real trial, insert the candidate into a temporary copy at the higher of the draft and candidate versions. Resolve cards and highlights through [host projection](../../src-tauri/src/table/server/screen/media.rs). Cancel stale previews on selection, source, campaign, authority or scene changes.

Use [copy rules](../../src/features/scenes/visual-cues.ts) for **From scenes**. Show existing player text, generate a fresh cue ID and distinct GM name, clear sound and automation, recheck artwork, and keep a feature only if its map layer resolves unambiguously. A replacement keeps the destination ID, order, name, timing and compatible links. Reset incompatible fields and show lost bindings before applying. Never turn a GM name into player text. Preserve the linked-sound trial in the cue inspector.

**Pass when** trying Waves in a version 1 scene and cancelling leaves it unchanged. Add and replace each take one undo step. No preview issues a live command. Check 390 px and desktop, keyboard and touch, a full scene, missing text, a revoked image, two matching maps and two Mist variations. Update picker steps in the [visual](../../tests/browser/scene-visuals.mjs) and [media](../../tests/browser/scene-media.mjs) walkthroughs while keeping their behavioural assertions.

### 3. Save reusable campaign effects

Store GM-only Markdown files with YAML frontmatter in `scenes/effects/<uuid>.md`. Reuse [record storage](../../src-tauri/src/storage/scenes/records.rs) conventions for validation, revision checks, rename-safe IDs, archive and preservation of the body and unknown metadata. Store shared campaign favourites in a separate versioned `scenes/effects/favourites.md` excluded from the definition scan. Key by built-in or campaign ID. On conflict reload and reapply the individual toggle. Archive hides a favourite until restored.

Expose dedicated list, read, save and favourite actions via [sceneCommand](../../src/lib/tauri.ts). Gate reads and writes on GM access and library support. Load summaries on demand and fetch a selection by ID and revision. Route effect writes and watcher events **before** the general [scenes directory check](../../src-tauri/src/storage/scenes.rs). Send an effects-only change hint to local and remote GMs. Refresh the gallery without [reloading every layout](../../src/features/scenes/library/use-scene-library.ts) or invalidating media. Preserve wider notifications in a mixed batch.

Route local and authorised remote GM edits through host storage. Check the open campaign and GM role again before committing. Handle watcher changes, conflicting saves, missing files, duplicate IDs and unsupported versions without overwriting drafts. Offer reload or save as a new copy. Keep incomplete and unsupported entries out of playback. Verify backup and restore. Players receive no library.

Instantiate settings representable by an existing cue directly into its existing fields. Recheck the selected revision and destination before applying. Edits or deletion of the source never change saved snapshots. Keep gallery state in memory. Never persist a hidden copy of campaign content.

**Pass when** a GM saves blue mist, uses it in two scenes, edits one, archives the original and restores a backup. Both scenes still play as saved on compatible older displays. Two GMs editing the same effect see a conflict. Older hosts ignore the new folder. With 500 entries check search, bounded visible tiles, one preview, no layout reload for an effect-only save and no library payload on routine refreshes.

### 4. Deliver one custom particle effect end to end

Introduce one new outer weather kind, `atmosphere`, with a versioned recipe. Start with exactly one particle layer. A GM chooses flake, glow or leaf, motion, colour, density, speed, size and drift. Supply **Snowfall**, **Embers** and **Autumn leaves** as editable examples. Keep strength as overall intensity. Start recipes with manual triggering only, including timed play, **Keep on**, **Off** and one optional linked sound. Existing cues retain their automatic triggers.

Example proposed campaign record, with the Markdown body available for private notes.

```yaml
---
id: 3b4297a2-e216-43ef-81d5-37a8cc08eed6
name: Lantern ash
version: 1
tags: [night, fire]
data:
  kind: atmosphere
  color: "#ffb34f"
  strength: 55
  recipe:
    version: 1
    layers:
      - id: b5d25d77-5bde-44cc-a96b-2d5edbd4fc75
        renderer: particles
        shape: glow
        motion: rise
        density: 60
        speed: 25
        size: 35
        drift: 15
---
```

Copy validated `data` into the cue alongside normal cue fields. The outer file version and inner recipe version evolve independently. Initial design limits are 4 KiB of UTF-8 JSON per recipe and integer sliders from 1–100, with signed drift from −100 to 100. Define units, bounds and defaults once. Test the same valid and invalid fixtures in TypeScript, Rust and the receiver. Reject non-finite numbers, unknown renderers, nested recipes, arbitrary markup, code, paths and URLs.

Round-trip private extensions by stable ID. Reject unsupported drawing semantics without rewriting the file. Replace [shallow comparisons](../../src/features/scenes/visual-presets.ts) and copies with structural equality and independent nested copies for history, dirty checks, variants, trial updates and approval fingerprints. An identical reload must stay clean. Editing a copied layer must leave its source and undo history intact.

Start with one Canvas 2D layer. Derive particle positions from index, a common seed and host elapsed time. Cap particle count and pixels, scale down work on slow devices, and provide a deterministic still for reduced motion. Dispose every callback and resource on replacement. Use the same drawing in the inspector, private preview, silent monitor, installed receiver and browser TV. Include new modules in [screen delivery](../../src-tauri/src/table/server/screen/delivery.rs). Complete the compatibility and failure checks below before enabling creation.

**Pass when** a GM creates Lantern ash offline, reopens it, plays it on two displays, adds a title and stops the ash alone. A second particle effect replaces the first in its own slot. A compatibility failure on either screen starts neither the manual visual nor its sound.

### 5. Compose several layers into one cue

Extend the recipe to at most three layers, painted back to front in list order. Start with particles, mist and a vignette. Let the GM add, duplicate, hide, reorder and remove layers, adjust individual colours and settings, and preview the result. Preserve IDs on reorder and assign new IDs on duplication. Preserve hidden layers privately, omit them from public output and require at least one visible layer.

Keep one atmosphere slot alongside the four existing weather slots. Internal mist belongs to the composition and never takes over standalone Mist. Use one host start, sequence, expiry, receipt per display, stop and linked voice per speaker. Bound aggregate work across the whole screen. Prefer a complete lower-cost drawing when ordinary weather is already active. Exclude cards, map links, text, per-layer sound, recursive groups and independent timers.

**Pass when** **Haunted forest** combines mist, green motes and a vignette behind a title. Replacing, timing out or stopping it leaves unrelated rain, music and the title intact. Test late joins, repeated triggers, failed drawing, clearing during preparation, reduced motion and a lost display.

### 6. Exchange data-only packs

Let the campaign host export selected definitions to a bounded, versioned pack. Show exactly which names, tags and appearances will leave the campaign. Allow only supported portable settings. Exclude notes, player text, scene links, assets, triggers, targets, approvals and audio. Preview requirements and conflicts before import. Validate the entire selected set through Rust before writing. Allocate fresh IDs and never overwrite.

Stage new files with a manifest of expected IDs and digests. Publish only a complete batch. Recover interrupted writes on reopen, preserving any externally changed file and reporting conflicts. Keep staging out of discovery, watcher refreshes and backups.

**Pass when** a pack works offline in an empty campaign. Test repeated import, oversize or invalid input, interrupted writes and exported bytes against private fixture text.

### 7. Add approved artwork

Start with a transparent static image or sprite sheet. Use the host's media approval pattern and a bounded, metadata-free public rendition. The current weather path calls `simple_visual` without checking artwork. Add a separate verified projection and asset delivery path before accepting any media. Bind approved bytes to the reviewed scene and recipient, extend [reference checks](../../src-tauri/src/storage/scenes/references.rs) to effects, scenes and trash, and recheck revocation before playback and delivery. Keep bytes outside polling and ordinary status. Add animated WebP or video only after measuring transparency, decoding, synchronisation and fallback on supported devices.

**Pass when** a missing or revoked asset prevents or stops only the affected composition and its voice. An unsupported format remains unavailable with an actionable reason. Private originals, paths and metadata never reach a player.

## Compatibility contract for stages 4 and 5

The feature branch builds on [development at 313ab13](https://github.com/serwidlick/campaign-forge/commit/313ab13e43c3d381065f02307067c653f47b3f7f). Scene versions 9–11 cover the three recipe levels.

| Stored appearance                 | Minimum scene and editor support | Display support                       |
| --------------------------------- | -------------------------------- | ------------------------------------- |
| Existing cue or library variation | Existing version 5–8 rules       | Existing foreground or weather checks |
| One particle layer, recipe v1     | Scene 9 and recipe editor v1     | Layered weather and recipe level ≥1   |
| Composition, recipe v2            | Scene 10 and recipe editor v2    | Layered weather and recipe level ≥2   |
| Static artwork, recipe v3         | Scene 11 and recipe editor v3    | Layered weather and recipe level ≥3   |

**Files and editors.** Negotiate library access separately. Derive the required scene version from the entire recipe, including hidden layers. Require matching [host and editor support](../../src-tauri/src/storage/scenes.rs) on list, load, preview, save, live copies, delete and restore. A v1 editor cannot open or rewrite a v2 scene. Show a warning and preserve the file. A supported host can still show the underlying picture to an older TV. Extend both scene and screen command capabilities in [tauri.ts](../../src/lib/tauri.ts).

**Draft compatibility.** Preserve the existing version floor for saved files and the [tested behaviour](../../tests/visual-cue-authoring.test.mjs) of legacy drafts. Track the pre-recipe floor through undo and redo. Recompute unsaved recipe requirements from the whole draft after each edit and before preview and save. Applying ash to a version 6 scene then removing it before first save should save version 6. Replacing it with Waves should save version 8. Once saved at version 9, removing ash keeps version 9. Repeat for a temporary v2 composition over v1. Never drop another feature's required version.

**Displays.** The [shared overlay](../scene-effects.md#group-scene-cues) supersedes the original recipe and weather capability checks. Keep [GM controls](../../src/features/table/screen-visuals.ts), [host checks](../../src-tauri/src/table/server/screen/visual.rs) and [active cues](../../src-tauri/src/table/server/screen/visual/active.rs) aligned. Verify repeated effects, independent expiry, group stops and linked voices.

**Live requests.** Require a matching GM capability and a layered weather request for recipes. Reject the legacy foreground and single-layer paths. Check every selected screen in the [host command](../../src-tauri/src/table/server/screen/visual/control.rs) before preparation and again before committing sound and visuals. If any target fails, reject the entire manual start with the screen and reason. No silent exclusions. Keep automatic Show and turn behaviour for existing effects.

**Monitor and privacy.** The [GM watch request](../../src-tauri/src/table/server/screen/observer.rs) is independent of TV polling. Negotiate its level separately and filter unsupported layers before serialising a monitor snapshot. An older [receiver](../../src-tauri/web/screen-cues.js) rejects an entire weather snapshot containing an unknown kind. Prove an old monitor still sees rain while the TV shows rain and ash. Monitors never acknowledge TV paint. Restrict [public output](../../src-tauri/src/table/share/scene/visual.rs) to approved drawing fields and timing. Omit private IDs, hidden layers, references, tags and GM text.

**Readiness and failure.** The current renderer signals a draw on mount. For recipes, prepare all visible layers offscreen and reveal together at the correct elapsed time. Accept a complete static fallback. Only then start the existing two-frame paint check. Honour expiry, the five-second held-start deadline and cancellation. Ignore late callbacks after replacement or Blank.

If drawing fails without a complete fallback, clear the entire local occurrence. Report its failed sequence even after an earlier success. Match the current presentation, screen and occurrence before the host releases that voice. Ignore stale or duplicate failures. Show partial delivery after acceptance, keep healthy displays running and never replay automatically.

**Size limits.** Test the largest valid poll with capabilities, playback, paint and failure receipts within the current 1,024-byte request limit. Respect the 1 MiB scene limit. Measure GM status at 12 cues across eight screens. Send only required button metadata, eligibility and minimum recipe level in place of repeating full recipes. Filter unsupported buttons and unsafe stop controls for older GMs.

## Release evidence

- Extend the [catalogue](../../tests/visual-presets.test.mjs), [editor](../../tests/visual-cue-authoring.test.mjs), [GM](../../tests/gm-visuals.test.mjs), [receiver](../../tests/table-screen.test.mjs) and [Rust storage](../../src-tauri/src/storage/scenes/tests/visual.rs) suites. Give [Rust preset tests](../../src-tauri/src/storage/scenes/visual.rs) a valid recipe fixture and explicit missing-recipe rejection. Retain existing map, card, weather and audio assertions.
- Exercise the version matrix, identical reloads, malformed and oversize data, changed source approvals, stale commands, late failures after paint, Blank, reconnect and independent sound release. Compare inspector, preview, monitor and TV output.
- Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm rust:check`, `pnpm rust:test`, `pnpm test:scenes` and `node tests/browser/display-parity.mjs` for implementation. Run `browser_display_walkthrough` and `browser_media_walkthrough` for receiver changes.
- Repeat the [30-trigger checks](scene-visual-cues.md#release-checks) on a browser and Android TV over Wi-Fi with a still and video. Record first paint, skew, dropped frames and audio continuity separately from local results. Use the existing targets of 95% painted within 500 ms and 95% of paired starts within 100 ms of each other. Require zero unintended shows, stale replays or audio restarts.

Ship each stage independently. Keep new creation and import controls unavailable until save, preview and playback agree on the supported format. Never downgrade or discard a saved effect to roll back a feature.

### Local verification on 16 December 2026

These measurements were taken on the effect library branch at [the original fd3c774 baseline](https://github.com/serwidlick/campaign-forge/commit/fd3c7747e3a8c9c14fd04fa4d4cc5eb36e0f661f), before the Waves update in [#97](https://github.com/serwidlick/campaign-forge/pull/97). The [two-display walkthroughs](../../tests/browser/visual-cues.mjs) ran serially on a Windows host using Chromium headless shell with `SCENE_BROWSER_GPU=1` and Radeon 780M graphics. Each row covers 30 triggers sent to both browser displays on loopback. The custom run alternated Lantern ash with the three-layer Haunted forest. Paint time estimates the first animation frame after insertion.

| Background | Effects           | Dispatch to frame, p95 | Display gap, p95 | Frame intervals over 34 ms | Dropped video frames, TV 1 and TV 2 |
| ---------- | ----------------- | ---------------------- | ---------------- | -------------------------- | ----------------------------------- |
| Video      | Custom atmosphere | 102 ms                 | 16 ms            | 2/531                      | 2/136 and 2/136                     |
| Video      | Original weather  | 113 ms                 | 16 ms            | 0/652                      | 0/164 and 0/164                     |
| Still      | Custom atmosphere | 108 ms                 | 16 ms            | 2/516                      | —                                   |
| Still      | Original weather  | 103 ms                 | 16 ms            | 0/588                      | —                                   |

The soundtrack on Screen 1 advanced without interruptions. Screen 2 stayed silent. The 95th percentile stayed below 500 ms for first paint and 100 ms for the gap between displays. In an earlier software-only run using SwiftShader, a short thunder cue expired before the test could check all three weather layers. A browser on Wi-Fi and a physical Android TV still need separate timing and playback checks.

The [500-file campaign test](../../src-tauri/src/storage/scenes/effects/tests.rs) returned 172,002 bytes of summaries in 322 ms and opened a single selection in 216 ms on this machine. Routine scene refreshes carried no library records. The [GM status test](../../src-tauri/src/table/server/screen/visual/control/tests.rs) measured 15,148 bytes for the visual controls across eight screens with 12 effects each. The timings are specific to this machine and fixture.
