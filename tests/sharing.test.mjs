import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const { appendPlayerSection, matchesSharedDraft, shareDraft } =
  await loadModule("/src/features/bible/player-section.ts");
test("the new section comes after every existing paragraph and is published with the draft", async () => {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, Markdown],
    contentType: "markdown",
    content: "Secret opening.\n\n## Lore\n\nMore secrets.",
  });
  appendPlayerSection(editor);
  const body = editor.getMarkdown();
  assert.match(
    body,
    /More secrets\.\s+## Players know\s+What the party has learned so far\.$/,
  );
  const pending = { current: { body, name: "Updated" } };
  const writes = [];
  await shareDraft(
    (patch) => Object.assign(pending.current, patch),
    true,
    ["a"],
    async () => {
      writes.push(pending.current);
    },
  );
  assert.deepEqual(writes, [
    { name: "Updated", body, shared: true, audience: ["a"] },
  ]);
  editor.destroy();
});

test("first publication includes the private page's recipients and the latest text", async () => {
  const { storage, store } = await loadModule("/tests/store-fixture.mjs");
  const page = {
    id: "letter",
    name: "Letter",
    tags: [],
    links: [],
    body: "Draft",
    version: "v1",
  };
  store.setState({ selected: page, selectedId: page.id });
  const writes = [];
  storage.saveElement = async ({ body, extra }) => {
    const saved = { ...page, body, ...extra };
    writes.push(saved);
    return saved;
  };
  let pending = {};
  const publish = (shared, ids) =>
    shareDraft(
      (patch) => Object.assign(pending, patch),
      shared,
      ids,
      () => store.getState().saveElement(page.id, pending),
    );
  await publish(false, ["a"]);
  assert.equal(writes[0].shared, false);
  pending = { body: "For A alone" };
  await publish(true, store.getState().selected.audience);
  assert.deepEqual(
    writes.filter((w) => w.shared),
    [{ ...page, body: "For A alone", shared: true, audience: ["a"] }],
  );
  assert.ok(matchesSharedDraft(writes[1], "\nFor A alone\n", ["a"]));
  assert.ok(!matchesSharedDraft(writes[1], "Draft", ["a"]));
  for (const audience of [[], ["b"], ["a", "b"], undefined]) {
    assert.ok(
      !matchesSharedDraft({ ...writes[1], audience }, "For A alone", ["a"]),
    );
  }
  await publish(true, []);
  assert.ok(!("audience" in writes.at(-1)));
});

async function editorSaves(type, fields, failFirst = false) {
  const { storage, store } = await loadModule("/tests/store-fixture.mjs");
  const page = {
    id: type,
    type,
    name: "At the gate",
    tags: [],
    body: "Notes",
    links: [],
    version: "original",
  };
  store.setState({ selected: { ...page, ...fields }, selectedId: page.id });
  const writes = [];
  storage.saveElement = async ({ extra }) => {
    writes.push(extra);
    if (failFirst && writes.length === 1) throw new Error("disk full");
    return { ...page, ...extra, version: "saved" };
  };
  return {
    writes,
    save: (patch) => store.getState().saveElement(page.id, patch),
  };
}

test("changing player access preserves untouched null fields on scene sources", async () => {
  for (const { type, ...extra } of [
    { type: "encounter", battle: null, combatants: [{ name: "Ayla" }] },
    { type: "character", portrait: "assets/ayla.png", custom: null },
  ]) {
    const { writes, save } = await editorSaves(type, {
      ...extra,
      shared: true,
    });
    for (const [shared, ids] of [
      [false, []],
      [true, ["a"]],
      [true, []],
    ]) {
      const pending = {};
      await shareDraft(
        (patch) => Object.assign(pending, patch),
        shared,
        ids,
        () => save(pending),
      );
      assert.deepEqual(writes.at(-1), {
        ...extra,
        shared,
        ...(ids.length && { audience: ids }),
      });
    }
  }
});

test("explicit removals stay removed after a retry and a later sharing change", async () => {
  const retained = { custom: null, audience: null, fog: null };
  const { writes, save } = await editorSaves(
    "map",
    { ...retained, grid: { size: 24 }, scale: { pixels: 40 } },
    true,
  );
  await save({ grid: null, scale: undefined });
  await save({});
  await save({ shared: false });
  assert.deepEqual(writes, [
    retained,
    retained,
    { ...retained, shared: false },
  ]);
});

test("invalid audience fields block sharing and survive unrelated edits", async () => {
  const { audienceOf } = await loadModule(
    "/src/features/table/players-model.ts",
  );
  const { isShared } = await loadModule("/src/features/player/player-model.ts");
  const { storage, store } = await loadModule("/tests/store-fixture.mjs");
  const page = {
    id: "letter",
    name: "Letter",
    tags: [],
    links: [],
    body: "Draft",
    version: "v1",
    shared: true,
  };
  const writes = [];
  storage.saveElement = async ({ body, extra }) => {
    const saved = { ...page, body, ...extra };
    writes.push(saved);
    return saved;
  };
  assert.deepEqual(audienceOf(page), []);
  assert.deepEqual(audienceOf({ audience: [] }), []);
  assert.deepEqual(audienceOf({ audience: ["a", "b"] }), ["a", "b"]);
  for (const audience of [
    null,
    "a",
    { id: "a" },
    [false],
    ["a", null],
    ["a", 3],
    ["a", ""],
    [" ", "a"],
    ["a", "two words"],
  ]) {
    const selected = { ...page, audience };
    store.setState({ selected, selectedId: page.id });
    await store.getState().saveElement(page.id, { body: "Updated" });
    const saved = writes.at(-1);
    assert.deepEqual(saved.audience, audience);
    assert.equal(audienceOf(saved), null);
    assert.equal(isShared(saved), false);
    assert.equal(matchesSharedDraft(saved, "Updated", []), false);
    assert.equal(matchesSharedDraft(saved, "Updated", ["a"]), false);
  }
  let repair;
  await shareDraft(
    (patch) => {
      repair = patch;
    },
    isShared(store.getState().selected),
    ["b"],
    () => store.getState().saveElement(page.id, repair),
  );
  assert.equal(writes.at(-1).shared, false);
  assert.deepEqual(writes.at(-1).audience, ["b"]);
});

test("the picker allows private selection and never removes the last restriction implicitly", async () => {
  const { AudiencePicker } = await loadModule(
    "/src/features/table/AudiencePicker.tsx",
  );
  const render = (shared, value) =>
    renderToStaticMarkup(
      createElement(AudiencePicker, {
        shared,
        players: [
          { id: "a", name: "Alice" },
          { id: "b", name: "Bob" },
        ],
        value,
        onChange: () => {},
      }),
    );
  assert.match(render(false, ["a"]), /Share with <strong>Alice<\/strong>/);
  assert.match(render(true, ["a"]), /<input[^>]*disabled[^>]*>Alice/);
  assert.doesNotMatch(render(true, ["a", "b"]), /disabled/);
  assert.doesNotMatch(render(true, ["removed"]), /Drop 1 removed/);
  assert.match(render(true, ["a", "removed"]), /Drop 1 removed/);
  const invalid = render(false, null);
  assert.match(invalid, /Invalid audience/);
  assert.doesNotMatch(invalid, /checked|<strong>Everyone/);
});
test("the section indicator matches the host's heading rules", async () => {
  const { hasPlayersSection } = await loadModule(
    "/src/features/player/player-model.ts",
  );
  assert.ok(hasPlayersSection("## Players know: ##"));
  assert.equal(hasPlayersSection("##\tPlayers know"), false);
  assert.ok(hasPlayersSection("Notes\r\n## \u0085PLAYERS KNOW. ##\r\nPublic"));
  for (const body of [
    "GM secret\n\n## \uFEFFPlayers know\n\nPublic",
    "GM secret\u2028## Players know\nPublic",
    "## Players know\u2029GM secret",
    "## Players \u212Anow",
    "GM secret\r## Players know",
  ])
    assert.equal(hasPlayersSection(body), false, JSON.stringify(body));
});
