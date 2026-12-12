import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
const { readSession, setBeatRole } = await loadModule(
  "/src/features/sessions/session-model.ts",
);
test("encounter IDs survive session reloads and role changes without requiring a title", () => {
  const beats = [{ id: "a", encounterId: "enc-42", role: "beat" }, { id: "b" }];
  const saved = readSession(JSON.parse(JSON.stringify({ beats }))).beats;
  assert.equal(setBeatRole(saved, "a", "encounter")[0].encounterId, "enc-42");
  assert.equal(saved[1].encounterId, undefined);
  assert.equal(
    readSession({ beats: [{ ...saved[0], encounterId: "" }] }).beats[0]
      .encounterId,
    undefined,
  );
});
