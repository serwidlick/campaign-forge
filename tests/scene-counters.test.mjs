import test from "node:test";
import assert from "node:assert/strict";
import { loadModule } from "./load-module.mjs";

const [model, records, placement, arrangement, { rollDice }] = await loadModule(
  [
    "/src/features/scenes/model.ts",
    "/src/features/scenes/records.ts",
    "/src/features/scenes/placement.ts",
    "/src/features/scenes/arrangement.ts",
    "/src/features/scenes/dice.ts",
  ],
);
const { newItem, newScene, samePicture, openDraft, edit, undo, redo, swap } =
  model;

test("saved counters are editable independent layers with undo and fully anonymous templates", () => {
  const scene = newScene();
  scene.items = [
    newItem("progress"),
    newItem("date", "festival-id"),
    newItem("countdown"),
    newItem("dice"),
  ];
  const [progress, date, timer, dice] = scene.items;
  progress.text = "Deliver parcels";
  dice.dice = { sides: 20, values: [17] };
  timer.durationSeconds = 214;
  const changes = [
    { ...progress, progress: { value: 4, total: 7 } },
    { ...date, sourceId: null },
    { ...timer, durationSeconds: 107 },
    { ...dice, dice: { sides: 20, values: [19] } },
  ];
  changes.forEach((changed, i) => {
    const before = scene.items[i];
    assert.equal(placement.emptySlot(before), false);
    assert.equal(model.placeholderAction(before), null);
    assert.equal(arrangement.movable({ ...before, frameLocked: true }), false);
    const draft = edit(openDraft(scene), {
      items: scene.items.map((item) => (item === before ? changed : item)),
    });
    assert.equal(samePicture(scene, draft.scene), false);
    assert.ok(samePicture(scene, undo(draft).scene));
    assert.ok(samePicture(draft.scene, redo(undo(draft)).scene));
    const replacement = swap(
      { ...before, frameLocked: true },
      "image",
      "other",
    );
    assert.ok(replacement.frameLocked);
    for (const key of ["durationSeconds", "progress", "dice"])
      assert.equal(replacement[key], undefined);
  });
  const template = records.templateFor(scene, "Four frames");
  assert.doesNotMatch(
    JSON.stringify(template),
    /Deliver parcels|festival-id|durationSeconds|values|total/,
  );
  const copy = records.instantiate(template, "Copy", 2);
  assert.deepEqual(
    copy.items.map((i) => i.kind),
    scene.items.map((i) => i.kind),
  );
  assert.equal(copy.items[2].durationSeconds, 60);
  assert.equal(copy.items[3].dice, undefined);
  assert.equal(copy.items[1].sourceId, undefined);
});

test("a different saved clock cannot inherit the displayed clock just because its pixels match", () => {
  const scene = newScene();
  scene.items = [newItem("countdown")];
  assert.equal(
    samePicture(scene, { ...scene, items: [newItem("countdown")] }),
    false,
  );
  const same = { ...scene, items: [{ ...scene.items[0], frameLocked: true }] };
  assert.equal(samePicture(scene, same), true);
  const copy = [
    newItem("image"),
    newItem("countdown"),
    newItem("progress"),
    newItem("countdown"),
  ];
  assert.deepEqual(model.moveLayer(copy, 0, 1), [
    copy[2],
    copy[1],
    copy[0],
    copy[3],
  ]);
  assert.equal(model.moveLayer(copy, 1, -1), copy);
});

test("compact turn order survives a new encounter and template without carrying names", () => {
  const order = { ...newItem("initiative", "source-a"), compact: true };
  const scene = { ...newScene(), items: [order] };
  const template = records.templateFor(scene, "Next");
  const [blank] = records.instantiate(template, "From template", 2).items;
  assert.equal(blank.sourceId, undefined);
  for (const item of [order, blank]) {
    assert.equal(swap(item, "initiative", "source-b").compact, true);
    assert.equal(swap(item, "text").compact, undefined);
  }
  assert.equal(
    samePicture(scene, { ...scene, items: [{ ...order, compact: false }] }),
    false,
  );
  const first = placement.placeLayer([], { kind: "countdown" });
  const second = placement.placeLayer(first.items, { kind: "countdown" });
  assert.ok(second.item.rect[1] >= first.item.rect[1] + first.item.rect[3]);
});

test("private dice stay bounded and contain only the requested faces", () => {
  for (const sides of [4, 6, 8, 10, 12, 20, 100]) {
    const dice = rollDice(10, sides);
    assert.equal(dice.length, 10);
    assert.ok(dice.every((n) => Number.isInteger(n) && n >= 1 && n <= sides));
  }
  for (const params of [
    [1, 0],
    [0, 20],
    [1, 21],
    [11, 6],
    [3.5, 6],
  ])
    assert.throws(() => rollDice(...params), RangeError);
});
