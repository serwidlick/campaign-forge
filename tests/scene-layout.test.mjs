import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { sameLayout, sameMix } = await loadModule(
  "/src/features/scenes/model.ts",
);

// The host compares this same saved layout when protecting the last live copy.
const explicit = JSON.parse(
  await readFile(new URL("./scene-layout.json", import.meta.url), "utf8"),
);
const omitted = structuredClone(explicit);
delete omitted.master;
delete omitted.crossfadeMs;
delete omitted.tracks[0].loopStartMs;
delete omitted.tracks[0].overlap;
delete omitted.tracks[0].continueOnShow;

test("saved layouts accept omitted mix defaults but still require a matching revision", () => {
  assert.ok(sameMix(omitted, explicit));
  assert.ok(sameLayout(omitted, explicit));
  assert.ok(sameLayout(explicit, omitted));
  assert.ok(!sameLayout(omitted, { ...explicit, revision: "newer" }));
});

test("mix changes, hidden content and GM notes still distinguish live copies", () => {
  for (const change of [
    { audioGroups: [{ ...explicit.audioGroups[0], mode: "playlist" }] },
    { master: 0 },
    { crossfadeMs: 1000 },
    ...[
      { repeatUntilStopped: true },
      { loopStartMs: 100 },
      { loopEndMs: 2000 },
      { overlap: true },
      { continueOnShow: true },
    ].map((track) => ({ tracks: [{ ...explicit.tracks[0], ...track }] })),
    { notes: "" },
    { items: [{ ...explicit.items[0], text: "Edited" }] },
  ]) {
    const changed = { ...explicit, ...change };
    assert.ok(!sameLayout(omitted, changed));
    assert.ok(!sameLayout(changed, omitted));
  }
});
