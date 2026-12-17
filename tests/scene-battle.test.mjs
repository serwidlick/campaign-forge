import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { loadModule } from "./load-module.mjs";
import { find, mount } from "./react-probe.mjs";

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

test("battle repairs use the draft guard for the encounter and its existing map only", async (t) => {
  const [{ SceneIssues }, { SceneScreens }, { useCampaignStore }] =
    await loadModule([
      "/src/features/scenes/SceneIssues.tsx",
      "/src/features/scenes/screen-context.ts",
      "/src/stores/campaign-store.ts",
    ]);
  const encounter = fight({ shared: false, battle: { map: map.id } });
  const item = newItem("battle", encounter.id);
  const sources = catalog([encounter, map], []);
  const opened = [];
  let row;
  await mount(
    t,
    () => {
      const list = SceneIssues({
        items: [item],
        sources,
        identities: new Map(),
      });
      const layer = find(list, (props) => props.item === item);
      row = layer.type(layer.props);
    },
    () => useCampaignStore.setState({ elements: [encounter, map] }),
    (child) =>
      createElement(
        SceneScreens.Provider,
        { value: { openSource: (id) => opened.push(id) } },
        child,
      ),
  );
  const action = (name) => find(row, (props) => props.children === name);
  action("Open encounter").props.onClick();
  action("Open map").props.onClick();
  assert.deepEqual(opened, [encounter.id, map.id]);
  assert.equal(sources.battle[0].available, false);
  for (const elements of [[encounter], [encounter, { ...map, type: "npc" }]]) {
    await act(() => useCampaignStore.setState({ elements }));
    assert.ok(action("Open encounter"));
    assert.equal(action("Open map"), undefined);
  }
});
