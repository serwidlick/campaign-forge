import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { dropIndex } = await loadModule("/src/components/use-list-drag.ts");

test("a dropped row lands beside the row under the pointer", () => {
  const ids = ["a", "b", "c", "d"];
  const drop = (id, anchorId, edge) => {
    const to = dropIndex(ids, id, { anchorId, edge });
    const next = ids.filter((other) => other !== id);
    next.splice(to, 0, id);
    return next.join("");
  };
  assert.equal(drop("a", "d", "after"), "bcda");
  assert.equal(drop("a", "c", "before"), "bacd");
  assert.equal(drop("d", "a", "before"), "dabc");
  assert.equal(drop("d", "a", "after"), "adbc");
  assert.equal(drop("b", "a", "after"), "abcd");
  assert.equal(drop("b", "c", "before"), "abcd");
});

test("a row or a place that is gone moves nothing", () => {
  assert.equal(dropIndex(["a", "b"], "z", { anchorId: "a" }), -1);
  assert.equal(dropIndex(["a", "b"], "a", { anchorId: "z" }), -1);
  assert.equal(dropIndex(["a", "b"], "a", {}), -1);
});
