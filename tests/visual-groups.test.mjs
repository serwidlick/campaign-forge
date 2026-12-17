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

test("grouping a legacy scene is explicit and undo restores the original order and version", () => {
  const rain = make("rain"),
    waves = make("waves");
  const draft = model.openDraft({
    ...scene,
    version: 8,
    visualCues: [rain, waves],
  });
  const first = groups.stepVisualCue(draft.scene, waves, -1);
  assert.deepEqual(first.visualCues, [waves, rain]);
  assert.equal(model.edit(draft, first).scene.version, 8);
  const grouped = model.edit(draft, groups.addVisualGroup(draft.scene));
  assert.equal(grouped.scene.version, 12);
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

test("an artwork and particles combine without tinting the PNG or reusing source layer IDs", () => {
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
  const { combined, patch, destination } = groups.combineAtmospheres(
    original,
    groupId,
  );
  assert.equal(combined.sourceId, art.sourceId);
  assert.equal(combined.durationMs, 6000);
  assert.equal(combined.trackId, undefined);
  assert.equal(combined.recipe.layers[0].color, snow.color);
  assert.equal(combined.recipe.layers[1].color, undefined);
  assert.equal(recipes.recipeProblem(combined), undefined);
  assert.notEqual(combined.recipe.layers[0].id, snow.recipe.layers[0].id);
  assert.deepEqual(groups.members(patch, groupId), [combined]);
  assert.deepEqual(
    groups.members(patch, destination.id),
    [snow, art].map((c) => ({ ...c, groupId: destination.id })),
  );
  const secondArt = { ...art, id: model.itemId(), sourceId: model.itemId() };
  assert.match(
    groups.combineAtmospheres(
      { ...original, visualCues: [art, secondArt] },
      groupId,
    ).problem,
    /one artwork/,
  );
  assert.equal(
    groups.combineAtmospheres(
      { ...original, visualCues: Array(12).fill(snow) },
      groupId,
    ).patch,
    undefined,
  );
});
