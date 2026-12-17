import assert from "node:assert/strict";
import test from "node:test";
import { screenEffects } from "../src-tauri/web/screen-effects.js";
import fixtures from "./effect-recipes.json" with { type: "json" };
import { loadModule } from "./load-module.mjs";

const [presets, cues, screens, recipes, model, catalogue] = await loadModule([
  "/src/features/scenes/visual-presets.ts",
  "/src/features/scenes/visual-cues.ts",
  "/src/features/table/screen-visuals.ts",
  "/src/features/scenes/effects/recipes.ts",
  "/src/features/scenes/model.ts",
  "/src/features/scenes/effects/catalogue.ts",
]);

test("every editor preset has a matching display effect and weather options", () => {
  const publicKinds = new Set();
  const weatherKinds = new Set();
  const original = cues.newVisualCue();
  const ids = new Set();
  for (const preset of presets.visualPresets) {
    const { kind, family, label, flash } = preset;
    assert.ok(!ids.has(kind), "Duplicate preset ID " + kind);
    ids.add(kind);
    assert.ok(label.trim(), kind);
    assert.equal("version" in preset, false, kind);
    const cue = presets.changePreset(original, kind);
    assert.equal(
      model.editedScene(model.newScene(), { visualCues: [cue] }).version,
      model.sceneVersion,
      kind,
    );
    // Only the host can resolve artwork and map features. Model its public
    // output here and exercise real permission checks in the Rust tests.
    let effect = cue;
    if (kind === "atmosphere") effect = recipes.localAtmosphere(cue);
    if (family === "highlight")
      effect = { ...cue, kind: "focus", center: [0.5, 0.5] };
    if (family === "card") effect = { ...cue, data: "iVBORw0KGgoAAAANSUhEUg" };
    if (family === "title") effect = { ...cue, text: "A new day" };
    publicKinds.add(effect.kind);
    if (family === "weather") weatherKinds.add(kind);
    assert.equal(typeof screenEffects.prepare(effect), "function", kind);
    assert.equal(
      !!screenEffects.prepare({ ...effect, strength: 75 }),
      family === "weather",
      kind,
    );
    assert.equal(
      !!screenEffects.prepare({ ...effect, flash: false }),
      flash,
      kind,
    );
  }
  assert.deepEqual(new Set(screenEffects.kinds), publicKinds);
  assert.deepEqual(new Set(screenEffects.weatherKinds), weatherKinds);
});

test("the editor and receiver accept only their own projection of validated recipes", () => {
  const cue = presets.changePreset(cues.newVisualCue(), "atmosphere");
  const project = (recipe) => ({
    ...cue,
    recipe: {
      version: recipe.version,
      layers: recipe.layers
        .filter((l) => !l.hidden)
        .map(({ id, hidden, ...settings }) => settings),
    },
  });
  assert.equal(screenEffects.prepare({ ...cue, recipe: undefined }), undefined);
  for (const recipe of fixtures.valid) {
    const privateCue = {
      ...cue,
      recipe,
      sourceId: recipe.version === 3 ? "picture" : undefined,
    };
    assert.equal(cues.cueProblem(privateCue), undefined);
    assert.equal(screenEffects.prepare(privateCue), undefined);
    const effect = project(recipe);
    if (recipe.version === 3) effect.visualSeq = 5;
    assert.equal(typeof screenEffects.prepare(effect), "function");
    assert.equal("minimum" in catalogue.currentTile(privateCue), false);
  }
  for (const recipe of fixtures.invalid) {
    assert.ok(cues.cueProblem({ ...cue, recipe }), JSON.stringify(recipe));
    assert.equal(
      screenEffects.prepare(project(recipe)),
      undefined,
      JSON.stringify(recipe),
    );
  }
});

test("shared controls start inside their ranges and the display accepts both bounds", () => {
  const { durationMs, radius, strength } = presets.visualSettings;
  const cue = cues.newVisualCue();
  assert.equal(cue.durationMs, durationMs.default);
  assert.equal(cue.radius, radius.default);
  for (const { min, max, default: initial } of [durationMs, radius, strength]) {
    assert.ok(min <= initial && initial <= max);
  }
  const weather = presets.changePreset(cue, "rain");
  for (const [effect, field, range] of [
    [cue, "durationMs", durationMs],
    [cue, "radius", radius],
    [weather, "strength", strength],
  ]) {
    const valid = (value) =>
      !!screenEffects.prepare({ ...effect, [field]: value });
    assert.ok(valid(range.min), field);
    assert.ok(valid(range.max), field);
    assert.ok(!valid(range.min - 1), field);
    assert.ok(!valid(range.max + 1), field);
  }
});

test("preset defaults are independent and new settings participate in change detection", () => {
  const first = cues.newVisualCue();
  const second = presets.changePreset(first, "focus");
  assert.notEqual(first.center, second.center);
  assert.equal(
    presets.sameVisualCue(first, { ...second, strength: null }),
    true,
  );
  assert.equal(
    presets.sameVisualCue(first, { ...second, center: [0.1, 0.2] }),
    false,
  );
  const extended = { ...second, futureOption: false };
  assert.equal(presets.sameVisualCue(first, extended), false);
  assert.equal(presets.sameVisualCue(extended, first), false);
  assert.equal(presets.changePreset(extended, "rain").futureOption, undefined);
});

test("weather starts in its own colour without replacing one the GM chose", () => {
  const amber = cues.newVisualCue();
  const rain = presets.changePreset(amber, "rain");
  const waves = presets.changePreset(rain, "waves");
  assert.notEqual(rain.color, amber.color);
  assert.equal(waves.color, presets.visualPreset("waves").color);
  assert.equal(presets.changePreset(waves, "focus").color, amber.color);
  const blood = { ...rain, color: "#ff6467" };
  assert.equal(presets.changePreset(blood, "waves").color, "#ff6467");
  for (const kind of ["rain", "mist", "thunder", "waves"])
    assert.notEqual(presets.visualPreset(kind).color, amber.color, kind);
  for (const { color, kind } of presets.visualPresets)
    assert.match(color, /^#[0-9a-f]{6}$/, kind);
});

test("unknown presets are unavailable at every boundary, including on a modern display", () => {
  for (const kind of ["new-kind", "__proto__", "constructor"]) {
    const cue = { ...cues.newVisualCue(), kind };
    assert.equal(presets.visualPreset(kind), undefined);
    assert.ok(cues.cueProblem(cue));
    assert.equal(screenEffects.prepare(cue), undefined);
    const screen = {
      target: 1,
      visualSeq: 0,
      activeVisuals: [],
      visualCues: [cue],
    };
    assert.match(
      screens.visualIssue([screen], cue.id),
      /unavailable on Screen 1/,
    );
  }
});

test("the editor requires a current scene format and unified visual playback", () => {
  const host = { sceneVersion: 14, playbackRevision: 3 };
  assert.equal(model.isCurrentLibrary(host), true);
  assert.equal(model.isCurrentLibrary({ ...host, sceneVersion: 12 }), false);
  assert.equal(model.isCurrentLibrary({ sceneVersion: 14 }), false);
  assert.equal(model.isCurrentLibrary({ ...host, playbackRevision: 1 }), false);
  for (const tile of catalogue.builtIns)
    assert.equal("minimum" in tile, false, tile.key);
});

test("every selected display must support the shared overlay, including for Waves", () => {
  const waves = presets.changePreset(cues.newVisualCue(), "waves");
  const rain = presets.changePreset(cues.newVisualCue(), "rain");
  const unsupported = { target: 1, visualSeq: 0, visualCues: [waves, rain] };
  const ready = { ...unsupported, target: 2, activeVisuals: [] };
  for (const cue of [rain, waves]) {
    assert.equal(screens.visualIssue([ready], cue.id), undefined);
    assert.match(
      screens.visualIssue([ready, unsupported], cue.id),
      /unavailable on Screen 1/,
    );
  }
});
