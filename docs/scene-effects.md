# Extending scene effects

A **cue** is a saved instruction with a GM name, timing, colour and optional sound. A **preset** chooses what appears. Its **family** supplies the controls and validation shared by related effects. For example, rain and mist use the same strength control and different drawing functions.

## Add a variation with existing settings

For one campaign, use [Create effect or Save to My effects](playing-at-the-table.md#make-and-reuse-an-effect). Other scenes take independent copies. For a built-in style available to every campaign, add a record to `variations` in [visual-presets.json](../src-tauri/visual-presets.json). Give the entry a unique, permanent ID. IDs also identify favourites. For example, this light rain uses the existing Rain drawing.

```json
{
  "id": "drizzle",
  "name": "Drizzle",
  "tags": ["rain", "light"],
  "data": { "kind": "rain", "color": "#90b4ca", "strength": 25 }
}
```

Omitting strength keeps the 50% default. See [catalogue tests](../tests/visual-presets.test.mjs). For particles, follow `snowfall`. The editor supplies layer IDs when a variation is used. Keep paths, source references, executable code, player text and linked sounds out of portable definitions.

The gallery builds its stills from the visible shapes and colours. Adding a particle variation needs no new thumbnail or React branch. If you add a primitive, keep the compact symbol and colour pairs in `swatchesFor` and Rust’s `EffectRecipe::swatches` aligned. Add its sample to [EffectStill](../src/features/scenes/effects/EffectStill.tsx) without loading private artwork.

## Group scene cues

Scene version 13 stores private `visualCueGroups` with a stable ID, name and playback mode. Each grouped cue stores one `groupId`. Array order determines group and row order. **Reuse group** copies saved definitions with fresh IDs. Scene versions describe saved fields. A single check on the scene library enforces the current format and playback protocol for every cue. The library and editor expose the full catalogue without per-preset host versions.

The [host](../src-tauri/src/table/server/screen/visual/control.rs) resolves **Play all** against the confirmed picture, checks the entire audience and starts the members on one clock. A scene has up to 12 cue IDs. Each row can play once per screen, including multiple rows of the same kind. A new play of a row replaces only that row. A solo play gets a new sequence and survives a later group stop. Each play owns its own deadline, receipt and optional voice. Group names, membership and source IDs stay private.

The host, editor, GM, monitor and TV use [playback revision 2](../src-tauri/web/playback-revision.js). The TV checks `/api/screen/v2/preflight` before submitting a pairing code. An incompatible client must update or reload. The [receiver](../src-tauri/web/screen-cues.js) reports `visualSeq`, `visualLayers` for painted sequences and `visualFailed` for failures. Reload TV pages after updating the host. The [public snapshot](../src-tauri/src/table/server/screen/visual/active.rs) carries `seq`, `nowMs` and an ordered `layers` array. An empty array clears the overlay. A pointer-only update leaves it alone. Each entry has a unique sequence, a start, an optional end and a public drawing or hidden focus marker. The receiver places weather behind foreground cues and keeps that order even when assets decode late. Each card or artwork carries only an opaque `visualSeq` for its image. The TV and monitor fetch the approved PNG separately. A revocation or late load cannot substitute a different play.

Each GM stop includes the sequences of the intended plays on each TV. The host checks the pairing, presentation, picture and group ownership before removing only those plays. It retains the last 48 outcomes per display to report short cues that finish between status reads. Automatic Show and public Turn triggers wait independently for picture confirmation.

After a map pan or public turn, `keepVisuals` lets the GM accept a matching receipt from a newer frame of the same show and pairing. It does not authorise a command against a stale frame.

The receiver reports up to two failed linked voice IDs per poll in `playback.current.failedLinks` to stay within the 1 KiB request limit. A fresh mix drops retired IDs and makes room for the next pair. The host ignores voices that have already stopped. If the voice is still active, only its cue and sound end on that screen.

## Change an atmosphere

Snowfall, Embers and Autumn leaves are particle recipes. Edit the [shared particle brushes](../src-tauri/web/screen-particles.js) to change both the presets and effects made with the same shapes. Each brush draws its sprites once on a small detached canvas. The receiver samples depth, gusts, spin and spark trails at the current playback time, so a display joining halfway through can draw the same motion immediately. Keep the 240-particle budget shared across the recipe and draw distant particles first.

The [mist texture](../src-tauri/web/screen-weather.js) serves both custom mist and the standalone fog cue when WebGL is unavailable. Its three moving banks sample one horizontally repeating strip. Keep the seam invisible and use the same tint and time when switching renderers.

## Add a drawing primitive

Use **Together** groups to combine existing effects. To add a new drawing to **Create effect**, follow these steps.

1. Define the recipe format that stores the new drawing. Add the closed settings to [the shared types](../src/lib/types.ts), [appearance controls](../src/features/scenes/effects/EffectAppearance.tsx) and [Rust drawing enum](../src-tauri/src/storage/scenes/visual/recipe.rs). Put bounds and defaults in the catalogue. Count hidden layers when validating the recipe and omit them when projecting. Keep extension data under `metadata` or `x-*` keys.
2. Extend [the shared receiver](../src-tauri/web/screen-recipes.js) with validation, a deterministic brush and a complete static fallback. Use host elapsed time and bounded work. Release observers, animation callbacks, object URLs and temporary resources on replacement. A failed layer must fail the composition if it cannot fall back as a whole.
3. Update scene, editor, GM, monitor and display support together. The current scene format supports particles, mist, vignette and PNG artwork. A recipe describes one drawing. Keep the file versions for packs and Markdown definitions separate from the playback protocol.
4. Add valid and invalid [shared fixtures](../tests/effect-recipes.json), check old displays and verify the [delivered screen module](../src-tauri/src/table/server/screen/delivery.rs). Add new imports to the self-contained TV bundle and test harness. The host alone resolves campaign assets. An artwork layer gets a metadata-free PNG at most 512 pixels on its longest edge through a separate approved request.

## Add a standalone weather drawing

1. Add a stable ID under `families.weather` in [visual-presets.json](../src-tauri/visual-presets.json). Give it a label. Each preset uses the current scene format. Historical checks belong exclusively to the [offline converter](../src-tauri/src/storage/scenes/upgrade.rs). Set `flash` to `true` only if the renderer supports an optional screen flash. Set `color` if the usual amber would look wrong, as it does for water. A colour the GM has chosen is kept. The editor lists families and presets in file order. Add an icon in [VisualCueIcon.tsx](../src/features/scenes/VisualCueIcon.tsx). TypeScript checks coverage.
2. Update [editor support](../src-tauri/src/storage/scenes.rs), [GM checks](../src/features/scenes/visual-presets.ts), [screen checks](../src/features/table/screen-visuals.ts), [host validation](../src-tauri/src/table/server/screen/visual.rs) and the [receiver](../src-tauri/web/screen-cues.js) together. Reject unsupported displays before dispatching a group.
3. Add the ID and drawing function to `weatherDrawings` in [screen-weather.js](../src-tauri/web/screen-weather.js). Follow `visualMist` for an animated layer. The [renderer](../src-tauri/web/screen-effects.js) updates an active layer in place when its strength changes. The [public weather types](../src-tauri/web/screen-cues.d.ts) derive the IDs from the catalogue.
4. Draw the static appearance first. Return any hooks the effect needs. The shared renderer mounts the layer, respects reduced motion and cancels its animations on removal. The TV, Now playing, private previews and **Try here** use the same drawing functions. Only the TV sends paint receipts.

| Hook                   | When to use it                                                                                                                |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `setStrength(percent)` | Update the existing nodes on first draw and slider changes. Keep the animation running.                                       |
| `measure()`            | Read layout after mounting, for example to fit a title.                                                                       |
| `animate(elapsed)`     | Start motion at the elapsed time in milliseconds when joining an effect. Keep flashes here so reduced motion suppresses them. |
| `dispose()`            | Release anything that outlives the layer, such as a WebGL context or a frame callback.                                        |

## Change the weather effects

Weather is drawn by WebGL shaders in [screen-shaders.js](../src-tauri/web/screen-shaders.js). Each effect lists its passes, the moment shown for reduced motion and the most pixels it may draw.

- **Rain** is falling streaks, distant curtains and small drops on the glass. A heavy drop darts down and leaves a few beads behind. Avoid a solid tail, which looks like a blob on a string.
- **Waves** is rough sea slapping the picture from the sides. Three sloshes in each 11.4-second cycle are heaved in from alternate edges: a sheet of water under a mass of broken white spray. Each crests after about a second, hangs, tears into drops and falls, and leaves some on the glass. Keep it foamy and heavy. A drawn wave shape, a foam pattern, a full-screen wash, smoke-like puffs and shiny clear water all looked wrong. The scene must stay in view.
- **Mist** is three depths of fog that drift at different speeds and curl as they move.
- **Thunder** gathers cloud along the top and strikes every 4.1 seconds, starting at once so it meets a linked sound. Only one overlapping Thunder cue may brighten the scene. Never add a flicker: fast flashes can cause seizures. Reduced motion and **Screen flash** off both remove the flash.

When you change them:

- Work out everything from the time and an index. There is no simulation state, so two TVs that start together show the same wave and the same bolt.
- Keep a light and a dark edge on anything small. White alone disappears on a parchment map.
- Noise that bends other noise must stay gentle, or foam and fog smear into streaks.
- Shaders compile in the background where the browser supports it. A TV compiles the slow ones once its first picture is up, so the first cue starts on time. A first **Try here** can start up to a second late. The clock starts with the first drawn frame, so the effect still plays from its beginning.
- Live receivers try the full weather programs first. A major performance caveat or software WebGL starts the same passes with a smaller pixel budget and roughly 30 draws per second. A slow TV can further lower resolution. Browsers with no usable WebGL, an exhausted four-context budget or persistent stalls use the [fallback drawings](../src-tauri/web/screen-weather.js). Mist uses Canvas 2D where available. SVG and CSS cover the other cases. Keep strength, elapsed time, single-flash limits and reduced motion consistent on both paths. A canvas gets `data-weather-renderer` after its first draw so a receiver test can distinguish a working shader from an empty layer.

## Add a control or family

The catalogue's `settings` section defines duration in milliseconds, radius as a fraction of the shorter canvas dimension and strength as a percentage. The GM editor, [Rust host](../src-tauri/src/storage/scenes/visual/presets.rs) and display use the same ranges. The host embeds the catalogue in the screen page, so a TV needs no extra fetch.

- Define new saved fields in [VisualCue](../src/lib/types.ts) and the [Rust scene model](../src-tauri/src/storage/scenes/visual.rs). Use one current schema, including Waves. An omitted strength means 50%. Handle historical formats in the [offline converter](../src-tauri/src/storage/scenes/upgrade.rs). The TV must report `visualLayers` even when it is empty.
- Apply the family defaults in the [preset factory](../src/features/scenes/visual-presets.ts) and the control in [VisualCueFields.tsx](../src/features/scenes/VisualCueFields.tsx). The common editor owns duration, colour and triggers. Switching presets starts with fresh family defaults. Keep new effect-specific options out of the common fields.
- Add immediate feedback in [cueProblem](../src/features/scenes/visual-cues.ts) and enforce the allowed fields and ranges in Rust. Declare any new public fields in [screen-cues.d.ts](../src-tauri/web/screen-cues.d.ts). Update [public projection](../src-tauri/src/table/share/scene/visual.rs) and the renderer validator together. Only send the values needed to draw. A map highlight becomes a focus ring. A card points to its approved rendition for that play. GM names, source IDs and private notes stay with the host.
- Add a loopable sound using the [built-in audio guide](../src-tauri/sounds/README.md). Audio routing and repetition belong to scene tracks. Each linked sound gets a separate voice on each routed speaker, even when two rows share one track. Stage the entire group before changing playback. Allow up to eight extra voices and 32 channels per speaker. The mixer releases only that voice when the occurrence ends. Timed cues also send `visualEndMs` to stop playback on the TV even between polls.

## Verify the change

Run `pnpm typecheck`, `pnpm test`, `pnpm rust:test` and `pnpm test:scenes`. The [catalogue tests](../tests/visual-presets.test.mjs) compare every preset with the display registry. The [receiver tests](../tests/table-screen.test.mjs) cover timing, cancellation and malformed effects. Add tests for any new option, including its default, boundaries, preset switching and rejection of outdated displays.

For receiver changes, run the opt-in Rust tests `browser_display_walkthrough` and `browser_media_walkthrough` on a machine with a supported browser. These exercise two loopback displays using the [self-contained screen page](../src-tauri/src/table/server/screen/delivery.rs). If you split out another browser module, include it in that page as well.

Run the two walkthroughs serially for timing measurements. Set `SCENE_BROWSER_GPU=1` to request hardware acceleration from Chromium and check which renderer the browser uses. The default preserves the browser’s normal headless settings. Record the renderer with the results because software rendering can slow both displays on a single machine.
