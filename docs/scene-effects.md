# Extending scene effects

A **cue** is a saved instruction with a GM name, timing, colour and optional sound. A **preset** chooses what appears. Its **family** supplies the controls and validation shared by related effects. For example, rain and mist use the same strength control and different drawing functions.

## Add a variation with existing settings

For one campaign, use [Create effect or Save to My effects](playing-at-the-table.md#make-and-reuse-an-effect). Other scenes take independent copies. For a built-in style available to every campaign, add a record to `variations` in [visual-presets.json](../src-tauri/visual-presets.json). Give the entry a unique, permanent ID. IDs also identify favourites. For example, this light rain uses the existing Rain drawing and replacement slot.

```json
{
  "id": "drizzle",
  "name": "Drizzle",
  "tags": ["rain", "light"],
  "data": { "kind": "rain", "color": "#90b4ca", "strength": 25 }
}
```

Explicit strength needs scene version 7. Omitting strength keeps the version 6 default. See [catalogue tests](../tests/visual-presets.test.mjs). For particles, follow `snowfall`. The editor supplies layer IDs when a variation is used. Keep paths, source references, executable code, player text and linked sounds out of portable definitions.

The gallery builds its stills from the visible shapes and colours. Adding a particle variation needs no new thumbnail or React branch. If you add a primitive, keep the compact symbol and colour pairs in `swatchesFor` and Rust’s `EffectRecipe::swatches` aligned. Add its sample to [EffectStill](../src/features/scenes/effects/EffectStill.tsx) without loading private artwork.

## Group scene cues

Scene version 12 adds private `visualCueGroups` with a stable ID, name and playback mode. Each grouped cue stores one `groupId`. Array order determines group and row order. The editor negotiates grouping separately from recipe support. Version 12 still uses recipe level 3, so reserve a newer scene version for the next drawing primitive.

The host resolves **Play all** against the confirmed picture, checks the entire audience and starts compatible members on one clock. A group can use one foreground slot and one of each weather kind. Keep [the editor conflict check](../src/features/scenes/visual-groups.ts) aligned with [host validation](../src-tauri/src/table/server/screen/visual/control.rs). The receiver gets the existing projected layers. Only the GM sees the group name and membership. A solo replay takes ownership of its slot so a later group stop leaves it running.

## Add a drawing primitive

For example, a new fog-like primitive with a different drawing inside a composition would need the following changes.

1. Reserve the next recipe level and scene version. Add the closed settings to [the shared types](../src/lib/types.ts), [layer editor](../src/features/scenes/effects/LayerEditor.tsx) and [Rust drawing enum](../src-tauri/src/storage/scenes/visual/recipe.rs). Put bounds and defaults in the catalogue. Count hidden layers for version checks and omit them when projecting. Keep extension data under `metadata` or `x-*` keys.
2. Extend [the shared receiver](../src-tauri/web/screen-recipes.js) with validation, a deterministic brush and a complete static fallback. Use host elapsed time and bounded work. Release observers, animation callbacks, object URLs and temporary resources on replacement. A failed layer must fail the composition if it cannot fall back as a whole.
3. Update scene, editor, GM, monitor and display capabilities together. A single particle layer uses scene 9 and recipe 1. A composition, mist or vignette uses scene 10 and recipe 2. Static PNG artwork uses scene 11 and recipe 3. These all use one layered weather slot called `atmosphere`. The four ordinary weather drawings still report `weatherVersion: 8`. File versions for packs and Markdown definitions are separate.
4. Add valid and invalid [shared fixtures](../tests/effect-recipes.json), check old displays and verify the [delivered screen module](../src-tauri/src/table/server/screen/delivery.rs). Add new imports to the self-contained TV bundle and test harness. The host alone resolves campaign assets. An artwork layer gets a metadata-free PNG at most 512 pixels on its longest edge through a separate approved request.

## Add a standalone weather drawing

1. Add a stable ID under `families.weather` in [visual-presets.json](../src-tauri/visual-presets.json). Give it a label and minimum scene version. Set `flash` to `true` only if the renderer supports an optional screen flash. Set `color` if the usual amber would look wrong, as it does for water. A colour the GM has chosen is kept. The editor lists families and presets in file order. Add an icon in [VisualCueIcon.tsx](../src/features/scenes/VisualCueIcon.tsx). TypeScript checks coverage.
2. Decide which displays understand the effect. A new public effect needs a new negotiated capability before release. An older display that supports layered weather may still lack the new drawing code. Update [editor support](../src-tauri/src/storage/scenes.rs), [GM version checks](../src/features/scenes/visual-presets.ts), [screen checks](../src/features/table/screen-visuals.ts), [host support](../src-tauri/src/table/server/screen/visual.rs) and the [receiver report](../src-tauri/web/screen-cues.js) together. Keep existing versions for presets that reuse an existing public representation.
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
- **Thunder** gathers cloud along the top and strikes every 4.1 seconds, starting at once so it meets a linked sound. The scene may brighten once per strike. Never add a flicker: fast flashes can cause seizures. Reduced motion and **Screen flash** off both remove the flash.

When you change them:

- Work out everything from the time and an index. There is no simulation state, so two TVs that start together show the same wave and the same bolt.
- Keep a light and a dark edge on anything small. White alone disappears on a parchment map.
- Noise that bends other noise must stay gentle, or foam and fog smear into streaks.
- Shaders compile in the background where the browser supports it. A TV compiles the slow ones once its first picture is up, so the first cue starts on time. A first **Try here** can start up to a second late. The clock starts with the first drawn frame, so the effect still plays from its beginning.
- A display that stays under 25 frames a second draws fewer pixels. If WebGL is missing, fails, or is still too slow, `withCanvas` in [screen-weather.js](../src-tauri/web/screen-weather.js) switches to the CSS drawing at the same strength. Keep both working.

## Add a control or family

The catalogue's `settings` section defines duration in milliseconds, radius as a fraction of the shorter canvas dimension and strength as a percentage. The GM editor, [Rust host](../src-tauri/src/storage/scenes/visual/presets.rs) and display use the same ranges. The host embeds the catalogue in the screen page, so a TV needs no extra fetch.

- Define new saved fields in [VisualCue](../src/lib/types.ts) and the [Rust scene model](../src-tauri/src/storage/scenes/visual.rs). Keep defaults compatible with old scenes. An omitted strength means 50% and lets unmodified rain and mist stay at version 6. Explicit strength or flash needs version 7. Waves needs version 8. The TV advertises `weatherVersion` so the host can check the selected displays before starting a new effect.
- Apply the family defaults in the [preset factory](../src/features/scenes/visual-presets.ts) and the control in [VisualCueFields.tsx](../src/features/scenes/VisualCueFields.tsx). The common editor owns duration, colour and triggers. Switching presets starts with fresh family defaults. Keep new effect-specific options out of the common fields.
- Add immediate feedback in [cueProblem](../src/features/scenes/visual-cues.ts) and enforce the allowed fields and ranges in Rust. Declare any new public fields in [screen-cues.d.ts](../src-tauri/web/screen-cues.d.ts). Update [public projection](../src-tauri/src/table/share/scene/visual.rs) and the renderer validator together. Only send the values needed to draw. A map highlight becomes a focus ring. A card carries approved image bytes. GM names, source IDs and private notes stay with the host.
- Add a loopable sound using the [built-in audio guide](../src-tauri/sounds/README.md). Audio routing and repetition belong to scene tracks. A linked sound belongs to one foreground or weather occurrence on each speaker. The mixer releases only that voice when the occurrence ends. Timed cues also send `visualEndMs` to stop playback on the TV even between polls.

## Verify the change

Run `pnpm typecheck`, `pnpm test`, `pnpm rust:test` and `pnpm test:scenes`. The [catalogue tests](../tests/visual-presets.test.mjs) compare every preset with the display registry. The [receiver tests](../tests/table-screen.test.mjs) cover timing, cancellation and malformed effects. Add tests for any new option, including its default, boundaries, preset switching and older displays.

For receiver changes, run the opt-in Rust tests `browser_display_walkthrough` and `browser_media_walkthrough` on a machine with a supported browser. These exercise two loopback displays using the [self-contained screen page](../src-tauri/src/table/server/screen/delivery.rs). If you split out another browser module, include it in that page as well.

Run the two walkthroughs serially for timing measurements. Set `SCENE_BROWSER_GPU=1` to request hardware acceleration from Chromium and check which renderer the browser uses. The default preserves the browser’s normal headless settings. Record the renderer with the results because software rendering can slow both displays on a single machine.
