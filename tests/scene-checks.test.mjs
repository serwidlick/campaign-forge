import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const {
  newScene,
  newItem,
  encounterItems,
  openDraft,
  edit,
  undo,
  redo,
  pageEligibility,
  pagedSource,
} = await loadModule("/src/features/scenes/model.ts");

test("both encounter layers are one reversible insertion with independent IDs", () => {
  for (const portrait of [true, false]) {
    const items = encounterItems("fight", portrait);
    const base = newScene("blank", "Fight", 0, portrait);
    const draft = edit(openDraft(base, null), { items });
    assert.equal(items[0].kind, "battle");
    assert.equal(items[1].kind, "initiative");
    assert.notEqual(items[0].id, items[1].id);
    assert.ok(items.every((i) => i.sourceId === "fight"));
    assert.equal(
      items[0].rect[portrait ? 3 : 2],
      items[1].rect[portrait ? 1 : 0],
    );
    assert.deepEqual(undo(draft).scene.items, []);
    assert.deepEqual(redo(undo(draft)).scene.items, items);
    for (const part of ["battle", "initiative"])
      assert.deepEqual(
        encounterItems("fight", portrait, part).map((i) => [i.kind, i.rect]),
        [[part, [0, 0, 1, 1]]],
      );
  }
});

test("pages ignore hidden clips, count muted audio and measure the Unicode clue", () => {
  const item = { ...newItem("text"), text: "🌊".repeat(2000) };
  const s = {
    ...newScene(),
    items: [item],
    tracks: [{ video: { hidden: true } }],
  };
  assert.deepEqual(pagedSource(s, {}), { message: item.text });
  assert.match(
    pageEligibility({ ...s, items: [{ ...item, text: item.text + "!" }] }, {})
      .reason,
    /2,000/,
  );
  for (const track of [{ video: { hidden: false } }, { muted: true }]) {
    const withTrack = { ...s, tracks: [...s.tracks, track] };
    assert.equal(pagedSource(withTrack, {}), undefined);
    assert.match(pageEligibility(withTrack, {}).reason, /audio/);
  }
  assert.match(pageEligibility({ ...s, visualCues: [{}] }, {}).reason, /cues/);
  const handout = { ...s, items: [newItem("handout", "page")] };
  assert.deepEqual(
    pagedSource(handout, { handout: [{ id: "page", available: true }] }),
    { id: "page" },
  );
  assert.match(pageEligibility(handout, { handout: [] }).reason, /public/);
});
