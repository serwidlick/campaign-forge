import assert from "node:assert/strict";
import test from "node:test";
import { screenEffects } from "../src-tauri/web/screen-effects.js";
import fixtures from "./effect-recipes.json" with { type: "json" };
import { loadModule } from "./load-module.mjs";

const [presets, cues, screens, recipes] = await loadModule([
  "/src/features/scenes/visual-presets.ts",
  "/src/features/scenes/visual-cues.ts",
  "/src/features/table/screen-visuals.ts",
  "/src/features/scenes/effects/recipes.ts",
]);

test("every editor preset has a matching display effect and weather options", () => {
  const publicKinds = new Set();
  const weatherKinds = new Set();
  const original = cues.newVisualCue();
  const ids = new Set();
  for (const { kind, family, label, flash, version } of presets.visualPresets) {
    assert.ok(!ids.has(kind), "Duplicate preset ID " + kind);
    ids.add(kind);
    assert.ok(label.trim(), kind);
    assert.ok(version <= presets.latestVisualVersion, kind);
    const cue = presets.changePreset(original, kind);
    assert.equal(presets.visualCueVersion(cue), version, kind);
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
    if (recipe.version === 3) effect.artworkSeq = 5;
    assert.equal(typeof screenEffects.prepare(effect), "function");
    assert.equal(presets.visualCueVersion(privateCue), 8 + recipe.version);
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
      visualCuesV1: true,
      visualCuesV2: true,
      weatherCues: [],
      visualCues: [cue],
    };
    assert.match(screens.visualIssue([screen], cue.id), /Update Screen 1/);
  }
});

test("the editor requires both the scene format and matching host capabilities", () => {
  const host = {
    sceneVersion: 8,
    visualCuesV1: true,
    visualCuesV2: true,
    visualCuesV3: true,
    visualCuesV4: true,
  };
  assert.equal(presets.editorVisualVersion(host), 8);
  assert.equal(presets.editorVisualVersion({ ...host, sceneVersion: 7 }), 7);
  assert.equal(
    presets.editorVisualVersion({ ...host, visualCuesV4: false }),
    7,
  );
  assert.equal(presets.editorVisualVersion({ ...host, sceneVersion: 6 }), 6);
  assert.equal(
    presets.editorVisualVersion({ ...host, visualCuesV3: false }),
    6,
  );
  assert.equal(
    presets.editorVisualVersion({ ...host, visualCuesV2: false }),
    5,
  );
  assert.equal(
    presets.editorVisualVersion({ ...host, visualCuesV1: false }),
    0,
  );
});

test("waves require every selected display to support their drawing", () => {
  const waves = presets.changePreset(cues.newVisualCue(), "waves");
  const rain = presets.changePreset(cues.newVisualCue(), "rain");
  const legacy = {
    target: 1,
    visualCuesV1: true,
    visualCuesV2: true,
    visualCues: [waves, rain],
    weatherCues: [],
    weatherSeq: 0,
  };
  const modern = {
    ...legacy,
    target: 2,
    weatherVersion: screenEffects.weatherVersion,
  };
  for (const channel of ["visual", "weather"]) {
    assert.equal(screens.visualIssue([modern], waves.id, channel), undefined);
    assert.match(
      screens.visualIssue([modern, legacy], waves.id, channel),
      /Update Screen 1/,
    );
    assert.equal(
      screens.visualIssue([modern, legacy], rain.id, channel),
      undefined,
    );
  }
});
