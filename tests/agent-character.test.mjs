import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [{ findTool }, { storage, store }] = await loadModule([
  "/src/features/agent/agent-tools.ts",
  "/tests/store-fixture.mjs",
]);
const campaign = { id: "campaign", path: "campaign-folder", rules: "dnd5e" };
const character = {
  id: "pc",
  name: "Ash",
  type: "character",
  tags: [],
  links: [],
  version: "v12",
  body: "\nBody",
  sheet: {
    owner: "Mira",
    hp: { max: 20, current: 12, temp: 3 },
    inventory: [{ name: "Kit" }, { name: "Kit" }],
    extra: "keep",
  },
};
const changes = [];
storage.readElement = async (id) => ({ ...character, id });
storage.createElement = async (...args) => {
  changes.push(args);
  return character;
};
storage.saveElement = async (input) => {
  changes.push(input);
  return character;
};
storage.commitCharacter = async (input) => {
  changes.push(input);
  return character;
};
store.setState({
  campaign,
  refreshElements: async () => {},
  reloadElement: async () => {},
});
const update = (input) =>
  findTool("update_element").run({ id: "pc", baseVersion: "v12", ...input });
const edit = (sheet) => update({ fields: { sheet } });

test("an agent reads the revision and submits only changed sheet leaves", async () => {
  const text = await findTool("read_element").run({ id: "pc" });
  assert.match(text, /version: v12/);
  assert.match(
    await edit({
      hp: { current: 0, temp: null },
      personality: { flaws: "Hasty." },
    }),
    /^Updated character/,
  );
  assert.deepEqual(changes.splice(0), [
    {
      id: "pc",
      campaignId: campaign.id,
      campaignPath: campaign.path,
      baseVersion: "v12",
      patch: {
        version: 1,
        changes: [
          { path: ["hp", "current"], value: 0 },
          { path: ["hp", "temp"], value: null },
          { path: ["personality", "flaws"], value: "Hasty." },
        ],
      },
    },
  ]);
});

test("the assistant cannot replace sheets, set control fields or silently mix in other edits", async () => {
  for (const sheet of [
    null,
    {},
    [],
    { hp: {} },
    { hp: { current: -1 } },
    { hp: { current: 1.5 } },
    { hp: { current: 9, id: "replace" } },
    { abilities: { wis: 33 } },
    { owner: "me" },
    { role: "pc" },
    { audience: [] },
    { shared: true },
    { id: "pc" },
    { classes: [{ name: "Druid", level: 3 }] },
    { inventory: [] },
    { spellcasting: { spells: [] } },
    { actions: [] },
    { skills: [] },
    { resources: [{ used: 2 }] },
  ]) {
    assert.match(await edit(sheet), /^INVALID_INPUT/);
  }
  const sheet = { hp: { current: 8 } };
  for (const mixed of [
    { name: "Rename" },
    { body: "Rewrite" },
    { append: "Append" },
    { tags: ["new"] },
    { fields: { sheet, shared: true } },
    { fields: { sheet, role: "pc" } },
    { fields: { sheet, audience: ["me"] } },
  ]) {
    assert.match(
      await update({ fields: { sheet }, ...mixed }),
      /^INVALID_INPUT/,
    );
  }
  assert.match(
    await findTool("create_element").run({
      kind: "character",
      name: "New",
      fields: { sheet },
    }),
    /5e character sheet/,
  );
  assert.deepEqual(changes, []);
});

test("an agent cannot submit unversioned, stale or wrong-system edits", async () => {
  const fields = { sheet: { speed: "30 ft." } };
  assert.match(await update({ fields, baseVersion: undefined }), /baseVersion/);
  assert.match(await update({ fields, baseVersion: "v11" }), /^CONFLICT/);
  store.setState({ campaign: { ...campaign, rules: "generic" } });
  try {
    assert.match(await update({ fields }), /^INVALID_INPUT/);
  } finally {
    store.setState({ campaign });
  }
  assert.deepEqual(changes, []);
});

test("an ordinary assistant body append retains the existing sheet and checks its revision", async () => {
  assert.match(await update({ append: "Extra notes." }), /^Updated character/);
  const [write] = changes.splice(0);
  assert.equal(write.baseVersion, "v12");
  assert.equal(write.body, "\nBody\n\nExtra notes.\n");
  assert.deepEqual(write.extra.sheet, character.sheet);
});

test("standalone character metadata cannot bypass GM controls or the reviewed version", async () => {
  for (const fields of [
    { role: "pc" },
    { owner: "new owner" },
    { audience: null },
    { shared: true },
    { id: "changed" },
    { type: "item" },
  ]) {
    assert.match(await update({ fields }), /^INVALID_INPUT/);
    assert.match(
      await findTool("create_element").run({
        kind: "character",
        name: "New",
        fields,
      }),
      /^INVALID_INPUT/,
    );
  }
  assert.match(
    await update({ append: "extra", baseVersion: "v11" }),
    /^CONFLICT/,
  );
  assert.match(
    await update({ fields: { custom: 1 }, baseVersion: undefined }),
    /baseVersion/,
  );
  assert.deepEqual(changes, []);
});
