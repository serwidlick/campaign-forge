import assert from "node:assert/strict";
import test from "node:test";
import { act, Children } from "react";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

const [model, cues, records, presets, catalogue] = await loadModule([
  "/src/features/scenes/model.ts",
  "/src/features/scenes/visual-cues.ts",
  "/src/features/scenes/records.ts",
  "/src/features/scenes/visual-presets.ts",
  "/src/features/scenes/effects/catalogue.ts",
]);
const original = {
  ...model.newScene(),
  id: model.itemId(),
  revision: "saved",
  items: [{ ...model.newItem("text"), text: "A public clue" }],
};
const ring = cues.newVisualCue();
const title = {
  ...presets.changePreset(cues.newVisualCue([ring]), "title"),
  name: "GM shortcut",
  text: "The lighthouse",
};

test("cue groups opt into v12, keep separate IDs on duplicate and participate in layout history", () => {
  const landing = { id: model.itemId(), name: "Landing", mode: "together" };
  const singles = {
    id: model.itemId(),
    name: "Single cues",
    mode: "individual",
  };
  const flat = { ...original, version: 5, visualCues: [ring] };
  const grouped = model.edit(model.openDraft(flat), {
    visualCueGroups: [landing, singles],
    visualCues: [{ ...ring, groupId: landing.id }],
  });
  const { scene } = grouped;
  assert.equal(scene.version, 12);
  assert.equal(model.undo(grouped).scene, flat);
  assert.equal(model.redo(model.undo(grouped)).scene, scene);
  assert.equal(model.sameLayout(scene, structuredClone(scene)), true);
  const library = { scenes: [scene], media: [] };
  for (const patch of [
    { visualCueGroups: [singles, landing] },
    { visualCueGroups: [{ ...landing, name: "Dock" }, singles] },
    { visualCueGroups: [{ ...landing, mode: "individual" }, singles] },
    { visualCues: [{ ...ring, groupId: singles.id }] },
  ]) {
    const changed = model.edit(grouped, patch).scene;
    assert.equal(model.sameLayout(scene, changed), false);
    assert.equal(model.samePicture(scene, changed), true);
    assert.notEqual(
      model.previewRevision(scene, library),
      model.previewRevision(changed, library),
    );
  }
  const clear = { visualCueGroups: [], visualCues: [ring] };
  assert.equal(model.edit(grouped, clear).scene.version, 5);
  assert.equal(model.edit(model.openDraft(scene), clear).scene.version, 12);
  assert.equal(
    model.edit(model.openDraft(original), { visualCueGroups: [singles] }).scene
      .version,
    12,
  );
  const copy = model.duplicate(scene, 3);
  assert.notEqual(copy.visualCueGroups[0].id, landing.id);
  assert.notEqual(copy.visualCueGroups[1].id, singles.id);
  assert.equal(copy.visualCues[0].groupId, copy.visualCueGroups[0].id);
  assert.notEqual(copy.visualCues[0].id, ring.id);
  assert.doesNotMatch(
    JSON.stringify(records.templateFor(scene, "Frames")),
    /visualCueGroups|Landing/,
  );
});

test("changing an effect keeps its group, importing and saving an effect never carry the source group", () => {
  const first = { id: model.itemId(), name: "Beginning", mode: "together" };
  const last = { id: model.itemId(), name: "End", mode: "individual" };
  const cue = { ...ring, groupId: first.id };
  const scene = {
    ...original,
    version: 12,
    visualCueGroups: [first, last],
    visualCues: [cue],
  };
  const source = { ...scene, id: model.itemId() };
  const [tile] = catalogue.sceneTiles([source], scene);
  assert.equal(presets.changePreset(cue, "rain").groupId, first.id);
  assert.equal(cues.copyVisualCue(cue).groupId, first.id);
  assert.equal(cues.copyVisualCue(cue, "import").groupId, undefined);
  assert.equal(catalogue.instantiate(tile, original).groupId, undefined);
  assert.equal(catalogue.recordFrom(cue, cue.name, []).data.groupId, undefined);
  for (const effect of [tile, catalogue.builtIns[0]]) {
    const added = catalogue.instantiate(effect, scene);
    const replacement = catalogue.instantiate(effect, scene, cue);
    assert.equal(added.groupId, last.id);
    assert.equal(replacement.groupId, first.id);
    assert.equal(
      catalogue.candidateScene(scene, added).visualCues[1].groupId,
      last.id,
    );
    assert.equal(
      catalogue.candidateScene(scene, replacement, cue).visualCues[0].groupId,
      first.id,
    );
  }
});

test("recipe edits keep the saved floor and independent layers across undo and copies", () => {
  const ash = presets.changePreset(ring, "atmosphere");
  const v6 = { ...original, version: 6 };
  const added = model.edit(model.openDraft(v6), { visualCues: [ash] });
  assert.equal(added.scene.version, 9);
  const changed = model.edit(added, { notes: "notes" });
  const replay = model.redo(model.undo(changed));
  assert.equal(model.edit(replay, { visualCues: [] }).scene.version, 6);
  const waves = presets.changePreset(ash, "waves");
  assert.equal(model.edit(replay, { visualCues: [waves] }).scene.version, 8);
  const saved = model.openDraft(structuredClone(added.scene));
  assert.equal(model.edit(saved, { visualCues: [] }).scene.version, 9);
  const forest = {
    ...ash,
    recipe: {
      version: 2,
      layers: [
        ...ash.recipe.layers,
        { id: model.itemId(), renderer: "mist", opacity: 40 },
      ],
    },
  };
  const layered = model.edit(saved, { visualCues: [forest] });
  assert.equal(layered.scene.version, 10);
  assert.equal(model.edit(layered, { visualCues: [ash] }).scene.version, 9);
  assert.equal(presets.sameVisualCue(forest, structuredClone(forest)), true);
  const copy = cues.copyVisualCue(forest);
  assert.notEqual(copy.recipe.layers[0], forest.recipe.layers[0]);
  copy.recipe.layers[0].drift = -100;
  assert.notEqual(ash.recipe.layers[0].drift, -100);
  const variant = model.duplicate(layered.scene, 2);
  assert.notEqual(
    variant.visualCues[0].recipe.layers[1],
    forest.recipe.layers[1],
  );
  assert.equal(
    presets.sameVisualCue(forest, { ...forest, recipe: copy.recipe }),
    false,
  );
});

test("visual cues opt in to v5 on first edit, undo and redo, then stay v5 when removed", () => {
  const draft = model.openDraft(original);
  const withCue = model.edit(draft, { visualCues: [ring] });
  assert.equal(withCue.scene.version, 5);
  assert.deepEqual(model.pagedSource(original, {}), {
    message: "A public clue",
  });
  assert.equal(model.pagedSource(withCue.scene, {}), undefined);
  assert.equal(model.undo(withCue).scene, original);
  assert.equal(model.redo(model.undo(withCue)).scene, withCue.scene);
  const removed = model.edit(withCue, { visualCues: [] });
  assert.equal(removed.scene.version, 5);
  assert.equal(model.edit(removed, { notes: "edit" }).scene.version, 5);
  assert.equal(
    model.edit(removed, { audioGroups: [{ id: "group" }] }).scene.version,
    5,
  );
});

test("rich presets require v6, reset incompatible choices and retain manual sounds", () => {
  for (const kind of ["image", "portrait", "highlight", "rain", "mist"]) {
    const cue = presets.changePreset({ ...title, cueEvent: "show" }, kind);
    const withCue = model.edit(model.openDraft(original), {
      visualCues: [ring, cue],
    });
    assert.equal(withCue.scene.version, 6);
    assert.equal(model.undo(withCue).scene, original);
    assert.equal(model.edit(withCue, { visualCues: [title] }).scene.version, 6);
    assert.equal(cue.text, undefined);
    const manual = !["rain", "mist"].includes(kind);
    assert.equal(cue.cueEvent, manual ? undefined : "show");
    assert.equal(!!cues.cueProblem(cue), manual);
    assert.equal(
      presets.changePreset({ ...ring, trackId: "bell" }, kind).trackId,
      "bell",
    );
    assert.equal(
      presets.changePreset({ ...cue, sourceId: "picture" }, "edge").sourceId,
      undefined,
    );
  }
});

test("weather strength and thunder opt into v7, survive copies and clear on preset switches", () => {
  const legacy = presets.changePreset(ring, "mist");
  assert.equal(legacy.strength, undefined);
  assert.equal(presets.defaultWeatherStrength, 50);
  const draft = model.edit(model.openDraft(original), { visualCues: [legacy] });
  assert.equal(draft.scene.version, 6);
  for (const kind of ["rain", "mist", "thunder"]) {
    const cue = presets.changePreset({ ...ring, trackId: "sound" }, kind);
    assert.equal(presets.isWeather(kind), true);
    assert.equal(cue.trackId, "sound");
    assert.equal(presets.visualCueVersion(cue), kind === "thunder" ? 7 : 6);
    for (const strength of [0, 12.5, -1, 101, NaN])
      assert.ok(cues.cueProblem({ ...cue, strength }));
    for (const strength of [1, 50, 100]) {
      const next = { ...cue, strength };
      assert.equal(cues.cueProblem(next), undefined);
      const change = model.edit(draft, { visualCues: [next] });
      assert.equal(change.scene.version, 7);
      assert.equal(model.undo(change).scene, draft.scene);
      assert.equal(
        model.duplicate(change.scene, 12).visualCues[0].strength,
        strength,
      );
      assert.equal(cues.copyVisualCue(next).strength, strength);
      assert.equal(cues.copyVisualCue(next, "import").strength, strength);
      assert.equal(presets.changePreset(next, "focus").strength, undefined);
      const changed = model.edit(change, {
        visualCues: [{ ...next, strength: 42 }],
      });
      assert.equal(model.sameLayout(change.scene, changed.scene), false);
      assert.equal(model.samePicture(change.scene, changed.scene), true);
    }
  }
  assert.ok(cues.cueProblem({ ...ring, strength: 50 }));
  assert.ok(cues.cueProblem({ ...legacy, flash: true }));
  const bolt = { ...presets.changePreset(ring, "thunder"), flash: false };
  assert.equal(cues.copyVisualCue(bolt).flash, false);
  assert.equal(presets.changePreset(bolt, "mist").flash, undefined);
  const thunder = model.edit(draft, { visualCues: [bolt] });
  const flash = model.edit(thunder, { visualCues: [{ ...bolt, flash: true }] });
  assert.equal(model.sameLayout(thunder.scene, flash.scene), false);
  assert.equal(model.undo(flash).scene.visualCues[0].flash, false);
});

test("the strength slider updates a trial without retriggering its animation", async (t) => {
  const { useVisualTrial } = await loadModule(
    "/src/features/scenes/use-visual-trial.ts",
  );
  const cue = presets.changePreset(ring, "thunder");
  const scene = { ...original, version: 7, visualCues: [cue] };
  let trial;
  const render = await mount(t, ({ draft = scene }) => {
    trial = useVisualTrial(draft, draft.visualCues[0]);
  });
  await act(() => trial.start(cue));
  assert.equal(trial.strength, 50);
  const apply = (patch) =>
    render({ draft: { ...scene, visualCues: [{ ...cue, ...patch }] } });
  for (const strength of [25, 100, 61]) {
    await apply({ strength });
    assert.equal(trial.effect, cue);
    assert.equal(trial.strength, strength);
  }
  await apply({ kind: "rain" });
  assert.equal(trial.effect, null);
});

test("weather trials keep labels and strength live but stop on sound, visual or timing changes", async (t) => {
  const { useVisualTrial } = await loadModule(
    "/src/features/scenes/use-visual-trial.ts",
  );
  const cue = presets.changePreset(ring, "thunder");
  const scene = { ...original, version: 7, visualCues: [cue] };
  let trial;
  const render = await mount(t, ({ draft = scene }) => {
    trial = useVisualTrial(draft, draft.visualCues[0]);
  });
  const apply = (patch) =>
    render({ draft: { ...scene, visualCues: [{ ...cue, ...patch }] } });
  await act(() => trial.start(cue));
  for (const patch of [
    { name: "Storm above the harbour" },
    { cueEvent: "show" },
    { name: "Storm", strength: 75, cueEvent: "turn" },
  ]) {
    await apply(patch);
    assert.equal(trial.effect, cue);
    assert.equal(
      trial.strength,
      patch.strength ?? presets.defaultWeatherStrength,
    );
  }
  for (const patch of [
    { id: model.itemId() },
    { trackId: "sound" },
    { color: "#abcdef" },
    { durationMs: cue.durationMs + 1000 },
    { flash: false },
    { futureVisualSetting: true },
  ]) {
    await render({});
    await act(() => trial.start(cue));
    assert.equal(trial.effect, cue);
    await apply(patch);
    assert.equal(trial.effect, null);
  }
});

test("Preview can combine weather with a foreground and stop or replace just one layer", async (t) => {
  const { usePreviewTrials } = await loadModule(
    "/src/features/scenes/use-visual-trial.ts",
  );
  const rain = presets.changePreset(ring, "rain");
  const mist = presets.changePreset(cues.newVisualCue(), "mist");
  const thunder = presets.changePreset(cues.newVisualCue(), "thunder");
  const heavy = { ...cues.copyVisualCue(rain), strength: 100 };
  const scene = {
    ...original,
    version: 7,
    visualCues: [rain, mist, thunder, heavy, title],
  };
  let trials;
  const render = await mount(t, ({ live = false }) => {
    trials = usePreviewTrials(scene, live);
  });
  const toggle = (cue) => act(() => trials.toggle(cue));
  for (const cue of [rain, title, mist, thunder]) await toggle(cue);
  assert.deepEqual(trials.weather, [thunder, mist, rain]);
  assert.equal(trials.foreground.effect.id, title.id);
  await toggle(heavy);
  await act(() => trials.stopWeather(rain));
  assert.deepEqual(trials.weather, [heavy, thunder, mist]);
  await toggle(mist);
  await act(() => trials.stopWeather(thunder));
  assert.deepEqual(trials.weather, [heavy]);
  assert.equal(trials.foreground.effect.id, title.id);
  await render({ live: true });
  assert.deepEqual(trials.weather, []);
  assert.equal(trials.foreground.effect, null);
});

test("card approvals and media deletion checks include cue-only pictures", async () => {
  const { changesPreview } = await loadModule(
    "/src/features/scenes/use-scene-preview.ts",
  );
  const image = { ...presets.changePreset(ring, "image"), sourceId: "pic" };
  const portrait = {
    ...presets.changePreset(title, "portrait"),
    sourceId: "npc",
  };
  const scene = { ...original, version: 6, visualCues: [image, portrait] };
  const media = { id: "pic", approved: true, revision: "a" };
  const revision = (item) =>
    model.previewRevision(scene, { scenes: [scene], media: [item] });
  assert.equal(model.references(scene, "pic"), true);
  assert.equal(model.references(scene, "npc"), false);
  assert.notEqual(revision(media), revision({ ...media, approved: false }));
  assert.notEqual(revision(media), revision({ ...media, revision: "b" }));
  assert.ok(changesPreview({ elementIds: ["npc"] }, scene));
  assert.ok(!changesPreview({ elementIds: ["other"] }, scene));
  assert.ok(
    cues.cueProblem(image, scene, { image: [{ id: "pic", available: false }] }),
  );
  assert.equal(
    cues.cueProblem(image, scene, { image: [{ id: "pic", available: true }] }),
    undefined,
  );
});

test("a highlight is bound to one visible layer, source and stable feature through copies", () => {
  const layer = model.newItem("map", "island");
  const cue = {
    ...presets.changePreset(ring, "highlight"),
    sourceId: "island",
    layerId: layer.id,
    featureId: "main-pier",
  };
  const scene = { ...original, version: 6, items: [layer], visualCues: [cue] };
  assert.equal(cues.cueProblem(cue, scene), undefined);
  for (const key of ["sourceId", "layerId", "featureId"]) {
    const changed = { ...scene, visualCues: [{ ...cue, [key]: "other" }] };
    assert.equal(model.sameLayout(scene, changed), false);
    assert.equal(model.samePicture(scene, changed), true);
    assert.ok(cues.cueProblem({ ...cue, [key]: undefined }, scene));
  }
  const copy = model.duplicate(scene, 25);
  const highlight = copy.visualCues[0];
  assert.notEqual(highlight.layerId, layer.id);
  assert.equal(highlight.layerId, copy.items[0].id);
  assert.equal(highlight.featureId, cue.featureId);
  assert.equal(
    cues.copyVisualCue(cue, "import", [], copy).layerId,
    highlight.layerId,
  );
  const ambiguous = { ...copy, items: [layer, ...copy.items] };
  for (const target of [original, ambiguous]) {
    const imported = cues.copyVisualCue(cue, "import", [], target);
    assert.equal(imported.layerId, undefined);
    assert.equal(imported.featureId, undefined);
  }
  for (const items of [
    [],
    [{ ...layer, hidden: true }],
    [{ ...layer, sourceId: "elsewhere" }],
  ])
    assert.ok(cues.cueProblem(cue, { ...scene, items }));
});

test("cue order and private settings change the approved layout without changing the base picture", () => {
  const scene = { ...original, version: 5, visualCues: [ring, title] };
  const library = { scenes: [scene] };
  const rev = model.previewRevision(scene, library);
  const wire = JSON.parse(JSON.stringify(scene));
  assert.ok(model.sameLayout(wire, scene));
  for (const visualCues of [
    [title, ring],
    [ring],
    [{ ...ring, center: [0.1, 0.5] }, title],
    [{ ...ring, radius: 0.3 }, title],
    [ring, { ...title, text: "Another place" }],
    [ring, { ...title, name: "New private label" }],
    [ring, { ...title, durationMs: 9000 }],
    [ring, { ...title, cueEvent: "show" }],
    [ring, { ...title, trackId: "sound" }],
  ]) {
    const changed = { ...scene, visualCues };
    assert.ok(!model.sameLayout(changed, scene));
    assert.ok(model.samePicture(changed, scene));
    assert.notEqual(model.previewRevision(changed, library), rev);
  }
});

test("variants recreate cue ids and links to independent sounds while templates omit all visual content", () => {
  const trackId = model.itemId();
  const scene = {
    ...original,
    version: 5,
    tracks: [{ id: trackId }],
    visualCues: [ring, { ...title, trackId }],
  };
  const variant = model.duplicate(scene, 20);
  assert.notEqual(variant.visualCues[0].id, ring.id);
  assert.notEqual(variant.visualCues[1].id, title.id);
  assert.notEqual(variant.visualCues[1].trackId, trackId);
  assert.equal(variant.visualCues[1].trackId, variant.tracks[0].id);
  const layout = records.templateFor(scene, "Layout");
  assert.doesNotMatch(
    JSON.stringify(layout),
    /lighthouse|GM shortcut|visualCues/,
  );
});

test("switching to a title never copies GM text and duplicating a trigger leaves automation on the original", () => {
  const next = presets.changePreset({ ...ring, name: "Secret" }, "title");
  assert.equal(next.text, "");
  assert.equal(next.center, undefined);
  assert.ok(cues.cueProblem(next));
  assert.ok(cues.cueProblem({ ...next, text: "A\nB\nC" }));
  assert.ok(cues.cueProblem({ ...next, text: "A\tB" }));
  assert.ok(cues.cueProblem({ ...next, text: "🌊".repeat(101) }));
  assert.equal(cues.cueProblem({ ...next, text: "🌊".repeat(100) }), undefined);
  const copy = cues.copyVisualCue({ ...title, cueEvent: "show" });
  assert.equal(copy.cueEvent, undefined);
  assert.notEqual(copy.id, title.id);
  assert.equal(copy.text, title.text);
  assert.equal(presets.changePreset(copy, "edge").text, undefined);
});

test("copy from scene reuses only the visual and private name with a fresh id", () => {
  const linked = { ...title, trackId: model.itemId() };
  const imported = cues.copyVisualCue(linked, "import");
  assert.notEqual(imported.id, title.id);
  assert.equal(imported.name, title.name);
  assert.equal(imported.text, title.text);
  assert.equal(imported.trackId, undefined);
  assert.notEqual(
    cues.copyVisualCue(linked, "import", [imported]).name,
    imported.name,
  );
  assert.equal(cues.copyVisualCue(linked).trackId, linked.trackId);
  assert.equal(
    cues.copyVisualCue({ ...title, cueEvent: "show" }, "import").cueEvent,
    undefined,
  );
});

test("a deletion or repeated duplicate never creates identical default buttons", () => {
  const second = cues.newVisualCue([ring]);
  assert.equal(cues.newVisualCue([second]).name, "Cue 3");
  const long = { ...ring, name: "🌊".repeat(160) };
  const copy = cues.copyVisualCue(long, "duplicate", [long]);
  const repeated = cues.copyVisualCue(long, "duplicate", [long, copy]);
  assert.notEqual(copy.name, repeated.name);
  assert.equal(Array.from(repeated.name).length, 160);
});

test("only manual, unautomated sounds with immediate starts can be paired", () => {
  const sound = { id: "bell", kind: "effect", delayMs: 0 };
  const tracks = [
    sound,
    { ...sound, id: "delay", delayMs: 1 },
    { ...sound, id: "video", video: {} },
    { ...sound, id: "auto", cueEvent: "show" },
    { ...sound, id: "turn", cueEvent: "turn" },
    { ...sound, id: "loop", loop: true },
  ];
  assert.deepEqual(cues.linkableSounds({ tracks }), [sound]);
  const grouped = { ...sound, loop: true, groupId: "effects" };
  for (const mode of ["cues", "playlist", "together"]) {
    const scene = { audioGroups: [{ id: "effects", mode }], tracks: [grouped] };
    assert.deepEqual(
      cues.linkableSounds(scene),
      mode === "cues" ? [grouped] : [],
    );
  }
});

test("a private trial stops when the map moves even if the cue is unchanged", async (t) => {
  const { useVisualCues } = await loadModule(
    "/src/features/scenes/use-visual-cues.tsx",
  );
  const map = model.newItem("map", "island");
  const scene = { ...original, version: 5, items: [map], visualCues: [ring] };
  const library = { scenes: [scene], sceneVersion: 5, visualCuesV1: true };
  let view;
  const render = await mount(t, ({ draft = scene, live = false }) => {
    view = useVisualCues({ scene: draft, library, endBurst() {} }, live);
  });
  await act(() => find(view.inspector, (p) => p.open).props.open(ring.id));
  function tryHere() {
    const button = find(
      view.inspector,
      (p) => p.onClick && Children.toArray(p.children).includes("Try here"),
    );
    return act(() => button.props.onClick());
  }
  await tryHere();
  assert.equal(view.canvas.props.cue, ring);
  const moved = {
    ...scene,
    items: [{ ...map, view: { center: [0.4, 0.4], zoom: 2 } }],
  };
  await render({ draft: moved });
  assert.equal(view.canvas.props.cue, null);
  assert.equal(view.editing, ring.id);
  await tryHere();
  await render({ draft: moved, live: true });
  assert.ok(!view.canvas && !view.inspector);
  await render({ draft: moved });
  assert.equal(view.editing, undefined);
});
