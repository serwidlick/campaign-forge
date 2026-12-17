import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [model, groups, catalogue, recipes] = await loadModule([
  "/src/features/scenes/model.ts",
  "/src/features/scenes/visual-groups.ts",
  "/src/features/scenes/effects/catalogue.ts",
  "/src/features/scenes/effects/recipes.ts",
]);
const scene = model.newScene();
const make = (id) =>
  catalogue.instantiate(
    catalogue.builtIns.find((t) => t.id === id),
    scene,
  );

test("grouping an ungrouped scene is explicit and undo restores the original order and version", () => {
  const rain = make("rain"),
    waves = make("waves");
  const draft = model.openDraft({
    ...scene,
    version: 14,
    visualCues: [rain, waves],
  });
  const first = groups.stepVisualCue(draft.scene, waves, -1);
  assert.deepEqual(first.visualCues, [waves, rain]);
  assert.equal(model.edit(draft, first).scene.version, 14);
  const grouped = model.edit(draft, groups.addVisualGroup(draft.scene));
  assert.equal(grouped.scene.version, 14);
  const [individual, together] = grouped.scene.visualCueGroups;
  assert.equal(individual.mode, "individual");
  assert.equal(together.mode, "together");
  assert.deepEqual(
    groups.members(grouped.scene, individual.id).map((c) => c.id),
    [rain.id, waves.id],
  );
  assert.deepEqual(model.undo(grouped).scene, draft.scene);
  assert.equal(
    groups.placeVisualCue(grouped.scene, rain.id, { groupId: "missing" }),
    undefined,
  );
  assert.equal(
    groups.placeVisualCue(grouped.scene, rain.id, {
      groupId: together.id,
      anchorId: waves.id,
    }),
    undefined,
  );
  assert.equal(
    groups.placeVisualCue(grouped.scene, rain.id, {
      groupId: individual.id,
      anchorId: waves.id,
      edge: "before",
    }),
    undefined,
  );
});

test("reuse copies a saved group in one undo step and rebinds only unambiguous maps", () => {
  const group = { id: model.itemId(), name: "Storm", mode: "together" };
  const map = model.newItem("map", "island");
  const snow = {
    ...make("snowfall"),
    groupId: group.id,
    trackId: model.itemId(),
    strength: 71,
  };
  const rain = { ...make("rain"), groupId: group.id, cueEvent: "show" };
  const marker = {
    ...make("highlight"),
    groupId: group.id,
    layerId: map.id,
    sourceId: map.sourceId,
    featureId: "pier",
  };
  const source = {
    ...scene,
    id: model.itemId(),
    items: [map],
    visualCueGroups: [group],
    visualCues: [snow, rain, marker],
  };
  const targetMap = model.newItem("map", "island");
  const draft = model.openDraft({
    ...scene,
    items: [targetMap],
    visualCues: [make("snowfall")],
  });
  const target = draft.scene;
  const copy = groups.copyVisualGroup(target, source, group.id);
  assert.deepEqual(copy.reassign, ["linked sounds", "automatic triggers"]);
  const edited = model.edit(draft, copy.update);
  const added = edited.scene.visualCueGroups.at(-1);
  assert.notEqual(added.id, group.id);
  assert.equal(added.name, group.name);
  assert.equal(added.mode, group.mode);
  const rows = groups.members(edited.scene, added.id);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].strength, 71);
  assert.equal(rows[0].name, snow.name + " (copy)");
  assert.notEqual(rows[0].recipe.layers[0], snow.recipe.layers[0]);
  assert.equal(rows[0].trackId, undefined);
  assert.equal(rows[1].cueEvent, undefined);
  assert.equal(rows[2].layerId, targetMap.id);
  assert.equal(rows[2].featureId, "pier");
  for (const [index, row] of rows.entries()) {
    assert.notEqual(row.id, source.visualCues[index].id);
    assert.equal(row.kind, source.visualCues[index].kind);
  }
  assert.deepEqual(model.undo(edited).scene, target);
  const missing = groups.copyVisualGroup(scene, source, group.id);
  assert.ok(missing.reassign.includes("map details"));
  assert.equal(missing.update.visualCues[2].featureId, undefined);
  assert.equal(groups.copyVisualGroup(scene, source, "gone"), undefined);
  assert.equal(
    groups.copyVisualGroup(
      { ...scene, visualCues: Array(10).fill(rain) },
      source,
      group.id,
    ),
    undefined,
  );
});

test("multiple artwork and particle cues keep separate IDs, strengths, clocks and sound links", () => {
  const grouped = groups.addVisualGroup(scene);
  const groupId = grouped.visualCueGroups[0].id;
  const snow = {
    ...make("snowfall"),
    groupId,
    trackId: model.itemId(),
    durationMs: 1000,
  };
  const art = {
    ...make("embers"),
    groupId,
    sourceId: model.itemId(),
    recipe: recipes.recipeFor([recipes.newLayer("artwork")]),
    durationMs: 6000,
  };
  const original = { ...scene, ...grouped, visualCues: [snow, art] };
  const secondArt = { ...art, id: model.itemId(), sourceId: model.itemId() };
  const newCue = {
    ...snow,
    id: model.itemId(),
    strength: 75,
    trackId: model.itemId(),
  };
  const withArt = groups.placeVisualCue(original, secondArt, { groupId });
  const stacked = groups.placeVisualCue({ ...original, ...withArt }, newCue, {
    groupId,
  });
  assert.deepEqual(groups.members(stacked, groupId), [
    snow,
    art,
    secondArt,
    newCue,
  ]);
  assert.equal(
    groups.placeVisualCue({ ...original, ...stacked }, newCue, { groupId }),
    undefined,
  );
  assert.equal(recipes.effectColour(art), undefined);
  assert.equal(recipes.effectColour(snow), snow.color);
  assert.equal(recipes.recipeProblem(art), undefined);
  assert.equal(
    groups.placeVisualCue(
      { ...original, visualCues: Array(12).fill(snow) },
      secondArt,
      { groupId },
    ),
    undefined,
  );
});

test("saved compositions stay intact while a standalone drawing has one colour control", () => {
  const mist = recipes.newLayer("mist"),
    vignette = recipes.newLayer("vignette");
  const effect = make("snowfall");
  const single = recipes.editLayers(effect, [mist]);
  const edited = recipes.tintEffect(single, "#10428a");
  assert.equal(recipes.effectColour(edited), "#10428a");
  assert.equal(
    recipes.localAtmosphere(edited).recipe.layers[0].color,
    undefined,
  );
  assert.equal(recipes.localAtmosphere(edited).color, "#10428a");
  const original = recipes.editLayers(effect, [
    mist,
    ...effect.recipe.layers,
    vignette,
  ]);
  const tinted = recipes.tintEffect(original, "#4b853f");
  assert.deepEqual(tinted.recipe, original.recipe);
  assert.equal(recipes.effectColour(tinted), "#4b853f");
  assert.deepEqual(
    recipes.localAtmosphere(tinted).recipe.layers.map((l) => l.renderer),
    ["mist", "particles", "vignette"],
  );
});
