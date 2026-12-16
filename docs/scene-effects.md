# Extending scene effects

A **cue** is a saved instruction with a GM name, timing, colour and optional sound. A **preset** chooses what appears. Its **family** supplies the controls and validation shared by related effects. For example, rain and mist use the same strength control and different drawing functions.

## Add a weather preset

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
