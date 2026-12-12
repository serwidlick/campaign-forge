import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
test("create GM rows when the LAN origin has getRandomValues but no randomUUID", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const getRandomValues = crypto.getRandomValues.bind(crypto);
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues },
  });
  t.after(() => Object.defineProperty(globalThis, "crypto", original));
  const sessions = await loadModule("/src/features/sessions/session-model.ts");
  const beat = { ...sessions.newBeat(), title: "Bridge" };
  assert.deepEqual(sessions.readSession({ beats: [beat] }).beats, [beat]);
  for (const [path, name] of [
    ["encounters/encounter-model", "newCombatantId"],
    ["map/map-model", "newId"],
    ["map/travel-model", "newPaceId"],
    ["templates/dnd5e-model", "newId"],
  ]) {
    const model = await loadModule("/src/features/" + path + ".ts");
    assert.match(model[name](), /^[0-9a-f]{8}$/);
  }
});
