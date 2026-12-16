import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [{ catalog, labels, describe, newItem }] = await loadModule([
  "/src/features/scenes/model.ts",
]);

const page = (fields) => ({
  name: "Cellar fight",
  tags: [],
  links: [],
  updatedAt: "2026-12-16T19:00:00Z",
  shared: true,
  ...fields,
});
const map = page({ id: "cellar", type: "map", name: "Cellar" });
const fight = (fields) =>
  page({
    id: "fight",
    type: "encounter",
    combatants: [{ id: "a", name: "Ayla", element: "ayla" }],
    ...fields,
  });

test("only an encounter with a battle map is offered as a battle item", () => {
  assert.equal(labels.battle, "Battle map");
  assert.deepEqual(catalog([fight({}), map], []).battle, []);
  const [source] = catalog(
    [fight({ battle: { map: "cellar" } }), map],
    [],
  ).battle;
  assert.equal(source.id, "fight");
  assert.equal(source.available, true);
  // The map and every linked page are part of what the picture depends on.
  assert.deepEqual(source.links, ["ayla", "cellar"]);
});

test("a battle item goes stale when its map changes and warns when private", () => {
  const encounter = fight({ battle: { map: "cellar" } });
  const revision = (m) => catalog([encounter, m], []).battle[0].revision;
  assert.notEqual(
    revision(map),
    revision({ ...map, updatedAt: "2026-12-16T20:00:00Z" }),
  );
  const sources = catalog([{ ...encounter, shared: false }, map], []);
  assert.equal(
    describe(newItem("battle", "fight"), sources).warning,
    "Private",
  );
});
