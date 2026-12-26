import assert from "node:assert/strict";
import test from "node:test";
import { act, cloneElement, createElement } from "react";
import { find, mount } from "./react-probe.mjs";
import { loadModule } from "./load-module.mjs";

const [
  { storage, store },
  { flushOpenEditors },
  { readSheet5e, withClasses },
  { previewSheetPatch },
  { CharacterSheet5e },
] = await loadModule([
  "/tests/store-fixture.mjs",
  "/src/stores/campaign-store.ts",
  "/src/features/templates/dnd5e-model.ts",
  "/src/features/templates/sheet-save.ts",
  "/src/features/templates/CharacterSheet5e.tsx",
]);

// Use the real optimistic store and write queue. Each test scripts the
// storage replies and checks the actual operations sent to the host.
function fixture(id) {
  const original = {
    id,
    type: "character",
    name: "Ash",
    tags: [],
    links: [],
    version: "v1",
    updatedAt: "2026-12-17T09:00:00Z",
    body: "\n\nUnchanged body",
    customPage: true,
    sheet: {
      role: "pc",
      custom: { legacy: "Keep" },
      hp: { max: 20, current: null, temp: 0, extra: "keep" },
      classes: [
        {
          name: "Druid",
          subclass: "Circle of the Moon",
          level: 2,
          custom: "moon",
        },
        { name: "Barbarian", level: 1, custom: "rage" },
      ],
      inventory: [
        { name: "Kit", qty: 1, custom: "first" },
        { name: "Kit", qty: 1, custom: "second" },
      ],
    },
  };
  const campaign = { id: "campaign", path: "folder" };
  store.setState({
    campaign,
    selected: original,
    selectedId: id,
    loaded: {},
    paneIds: [],
    elements: [original],
    error: null,
    conflicts: {},
    saveStates: {},
  });
  const io = {
    sheetWrites: [],
    pageWrites: [],
    saved: original,
    reply: async () => original,
  };
  storage.readElement = async () => globalThis.structuredClone(io.saved);
  storage.listElements = async () => [globalThis.structuredClone(io.saved)];
  storage.commitCharacter = async (input) => {
    io.sheetWrites.push(globalThis.structuredClone(input));
    io.saved = await io.reply(input);
    return globalThis.structuredClone(io.saved);
  };
  storage.saveElement = async (input) => {
    io.pageWrites.push(globalThis.structuredClone(input));
    io.saved = {
      ...io.saved,
      ...input.extra,
      body: input.body,
      version: "page",
    };
    return globalThis.structuredClone(io.saved);
  };
  const typed = readSheet5e(original.sheet);
  const write = (patch) => store.getState().saveElement(id, patch);
  const edit = (sheet) => write({ sheet, role: "pc" });
  const current = (value) =>
    edit({ ...typed, hp: { ...typed.hp, current: value } });
  const savedHP = (value) => ({
    ...original,
    version: "v2",
    sheet: { ...original.sheet, hp: { ...original.sheet.hp, current: value } },
  });
  return { id, io, original, typed, write, edit, current, savedHP };
}

test("GM retry of a failed character edit sends the same versioned sheet patch, without a body write", async () => {
  const { id, io, current, write, savedHP } = fixture("retry");
  io.reply = async () => {
    throw Error("disk full");
  };
  await current(0);
  assert.equal(store.getState().saveStates[id], "failed");
  assert.equal(await flushOpenEditors(), false);
  assert.deepEqual(store.getState().selected.sheet, savedHP(0).sheet);
  io.reply = async () => savedHP(0);
  await write({}); // ElementEditor's Retry button
  assert.equal(await flushOpenEditors(), true);
  assert.equal(store.getState().saveStates[id], undefined);
  assert.equal(io.sheetWrites.length, 2);
  const [a, b] = io.sheetWrites;
  assert.equal(a.campaignId, "campaign");
  assert.equal(a.campaignPath, "folder");
  assert.equal(a.baseVersion, "v1");
  assert.deepEqual(a.patch, {
    version: 1,
    changes: [{ path: ["hp", "current"], value: 0 }],
  });
  assert.deepEqual(b, a);
  assert.deepEqual(io.pageWrites, []);
  assert.deepEqual(store.getState().selected.sheet, savedHP(0).sheet);
});

test("typing notes after a failed GM sheet edit drains the sheet first and preserves custom fields in the page write", async () => {
  const { io, current, write, savedHP } = fixture("notes");
  io.reply = async () => {
    throw Error("disk full");
  };
  await current(11);
  io.reply = async () => savedHP(11);
  await write({ body: "Updated notes" });
  assert.equal(await flushOpenEditors(), true);
  assert.equal(io.sheetWrites.length, 2);
  assert.equal(io.pageWrites.length, 1);
  const [page] = io.pageWrites;
  assert.equal(page.baseVersion, "v2");
  assert.equal(page.body, "Updated notes");
  assert.equal(page.extra.customPage, true);
  assert.deepEqual(page.extra.sheet, savedHP(11).sheet);
});

test("edits queued during ID adoption preserve duplicate metadata and send only the new changed field", async () => {
  const { io, original, typed, edit, write } = fixture("pending");
  const draft = {
    ...typed,
    inventory: typed.inventory.map((r, i) => (i ? { ...r, qty: 3 } : r)),
  };
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const adopted = {
    ...original.sheet,
    inventory: draft.inventory.map(({ id, qty }, i) => ({
      ...original.sheet.inventory[i],
      id,
      qty,
    })),
  };
  io.reply = async () => {
    if (io.sheetWrites.length === 1) {
      started.resolve();
      await release.promise;
      return { ...original, version: "v2", sheet: adopted };
    }
    return {
      ...original,
      version: "v3",
      sheet: { ...adopted, hp: { ...adopted.hp, current: 9 } },
    };
  };
  const first = edit(draft);
  await started.promise;
  const optimistic = store.getState().selected.sheet;
  const second = edit({ ...draft, hp: { ...draft.hp, current: 9 } });
  const notes = write({ body: "Notes during the save" });
  release.resolve();
  await Promise.all([first, second, notes]);
  assert.deepEqual(optimistic.inventory, adopted.inventory);
  assert.deepEqual(
    optimistic.inventory.map((r) => [r.qty, r.custom]),
    [
      [1, "first"],
      [3, "second"],
    ],
  );
  assert.deepEqual(
    io.sheetWrites.map((w) => w.baseVersion),
    ["v1", "v2"],
  );
  assert.deepEqual(io.sheetWrites[0].patch.changes[0].value, [
    { id: draft.inventory[0].id, _fromIndex: 0 },
    { id: draft.inventory[1].id, _fromIndex: 1, qty: 3 },
  ]);
  assert.deepEqual(io.sheetWrites[1].patch.changes, [
    { path: ["hp", "current"], value: 9 },
  ]);
  assert.equal(io.pageWrites[0].baseVersion, "v3");
  assert.equal(io.pageWrites[0].body, "Notes during the save");
  assert.deepEqual(io.pageWrites[0].extra.sheet.inventory, adopted.inventory);
  assert.equal(store.getState().selected.sheet.hp.current, 9);
});

test("a GM changing class levels retains custom class fields in both optimistic and acknowledged views", async () => {
  const { io, original, typed, edit } = fixture("class");
  const next = withClasses(
    typed,
    typed.classes.map((c, i) => (i ? c : { ...c, level: 3 })),
  );
  io.reply = async () => ({
    ...original,
    version: "v2",
    sheet: {
      ...original.sheet,
      classes: original.sheet.classes.map((c, i) =>
        i ? c : { ...c, level: 3 },
      ),
    },
  });
  const saving = edit(next);
  const immediate = store.getState().selected.sheet.classes;
  await saving;
  assert.deepEqual(
    immediate.map((c) => [c.level, c.custom]),
    [
      [3, "moon"],
      [1, "rage"],
    ],
  );
  assert.deepEqual(
    store.getState().selected.sheet.classes,
    io.saved.sheet.classes,
  );
  assert.deepEqual(io.pageWrites, []);
});

test("a page save cannot bypass validation of a newer optimistic sheet edit", async () => {
  const { io, id, current, write, savedHP } = fixture("page-race");
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  io.reply = async () => {
    if (io.sheetWrites.length === 1) throw Error("disk full");
    if (io.sheetWrites.length === 2) {
      started.resolve();
      await release.promise;
      return savedHP(11);
    }
    throw Error("Invalid sheet edit");
  };
  await current(11);
  const page = write({ body: "Updated notes" });
  await started.promise;
  const blocked = current(8);
  release.resolve();
  await Promise.all([page, blocked]);
  assert.equal(store.getState().saveStates[id], "failed");
  assert.equal(store.getState().selected.sheet.hp.current, 8);
  assert.equal(store.getState().selected.body, "Updated notes");
  assert.equal(io.saved.sheet.hp.current, 11);
  for (const call of io.pageWrites)
    assert.equal(call.extra.sheet.hp.current, 11);
  io.reply = async () => ({
    ...io.saved,
    sheet: savedHP(8).sheet,
    version: "v4",
  });
  await write({});
  assert.equal(io.saved.body, "Updated notes");
  assert.equal(io.saved.sheet.hp.current, 8);
  assert.equal(await flushOpenEditors(), true);
});

test("a stale GM draft never binds a legacy row index to a different file revision", async () => {
  const { id, io, edit, typed, original } = fixture("legacy-conflict");
  io.reply = async () => {
    throw Error("conflict: host changed the inventory");
  };
  await edit({
    ...typed,
    inventory: typed.inventory.map((item, i) =>
      i === 0 ? { ...item, qty: 4 } : item,
    ),
  });
  assert.equal(store.getState().conflicts[id], true);
  io.saved = {
    ...original,
    version: "v2",
    sheet: {
      ...original.sheet,
      inventory: [...original.sheet.inventory].reverse(),
    },
  };
  await store.getState().resolveConflict(id, "mine");
  assert.equal(io.sheetWrites.length, 1);
  assert.deepEqual(io.pageWrites, []);
  assert.equal(await flushOpenEditors(), false);
  assert.equal(store.getState().selected.sheet.inventory[0].qty, 4);
  assert.equal(io.saved.sheet.inventory[0].custom, "second");
  await store.getState().resolveConflict(id, "theirs");
  assert.equal(await flushOpenEditors(), true);
  assert.deepEqual(store.getState().selected.sheet, io.saved.sheet);
});

test("keep mine after a conflict patches the fresh version and preserves unrelated host data", async () => {
  const { id, io, current, savedHP } = fixture("conflict");
  io.reply = async () => {
    throw Error("conflict: another editor saved");
  };
  await current(5);
  assert.equal(store.getState().conflicts[id], true);
  await current(8);
  assert.equal(io.sheetWrites.length, 1);
  io.saved = {
    ...savedHP(4),
    sheet: { ...savedHP(4).sheet, custom: { legacy: "Host changed" } },
  };
  io.reply = async () => ({
    ...io.saved,
    version: "v3",
    sheet: { ...io.saved.sheet, hp: { ...io.saved.sheet.hp, current: 8 } },
  });
  await store.getState().resolveConflict(id, "mine");
  assert.equal(io.sheetWrites[1].baseVersion, "v2");
  assert.deepEqual(io.sheetWrites[1].patch.changes, [
    { path: ["hp", "current"], value: 8 },
  ]);
  assert.deepEqual(io.pageWrites, []);
  assert.equal(store.getState().selected.sheet.custom.legacy, "Host changed");
  assert.equal(await flushOpenEditors(), true);
});

// Simulate the host's version check and preservation of raw, unedited cells.
function acceptVersionedPatch(io) {
  io.reply = async ({ baseVersion, patch }) => {
    if (io.saved.version !== baseVersion) throw Error("conflict: host changed");
    return {
      ...io.saved,
      version: io.saved.version + "+",
      sheet: previewSheetPatch(io.saved.sheet, patch),
    };
  };
}

test("GM Keep mine remounts the latest character without rolling back private notes or a spent tracker on later edits", async (t) => {
  const { id, io, original, write } = fixture("conflict-follow-up");
  const wildShape = { id: "abcd1234", name: "Wild Shape", max: 2, used: 0 };
  const local = {
    ...original,
    shared: true,
    audience: ["old"],
    sheet: { ...original.sheet, resources: [wildShape] },
  };
  store.setState({ selected: local });
  io.saved = {
    ...local,
    version: "v2",
    shared: false,
    role: "npc",
    body: "New private notes",
    sheet: { ...local.sheet, resources: [{ ...wildShape, used: 1 }] },
  };
  delete io.saved.audience;
  acceptVersionedPatch(io);

  // Mirror the revision key used for ElementEditorFor in the bible.
  function Page({ children }) {
    const revision = store((s) => s.revisions[id] ?? 0);
    return cloneElement(children, { key: revision });
  }
  let view;
  await mount(
    t,
    () => {
      view = CharacterSheet5e({ element: store((s) => s.selected) });
    },
    undefined,
    (child) => createElement(Page, null, child),
  );
  const changeHP = (value) =>
    find(view, (p) => p["aria-label"] === "Current hit points").props.onChange({
      target: { value },
    });
  await act(async () => {
    changeHP("7");
    assert.equal(await flushOpenEditors(), false);
  });
  const latest = Promise.withResolvers();
  storage.readElement = () => latest.promise;
  await act(async () => {
    const resolving = store.getState().resolveConflict(id, "mine");
    // This keystroke is still in the editor debounce when the host replies.
    changeHP("6");
    latest.resolve(io.saved);
    await resolving;
  });
  assert.deepEqual(io.sheetWrites[1].patch.changes, [
    { path: ["hp", "current"], value: 6 },
  ]);
  assert.deepEqual(
    io.sheetWrites.map((w) => w.role),
    [undefined, undefined],
  );
  assert.equal(io.sheetWrites[1].baseVersion, "v2");
  assert.equal(io.pageWrites.length, 0);
  assert.deepEqual(store.getState().selected, io.saved);
  await act(async () => {
    find(view, (p) => p.label === "Speed").props.onChange("35 ft.");
    assert.equal(await flushOpenEditors(), true);
    await write({ tags: ["changed"] });
  });
  assert.deepEqual(io.sheetWrites[2].patch.changes, [
    { path: ["speed"], value: "35 ft." },
  ]);
  const [sent] = io.pageWrites;
  assert.equal(sent.extra.sheet.resources[0].used, 1);
  assert.equal(sent.extra.shared, false);
  assert.equal("audience" in sent.extra, false);
  assert.equal(sent.extra.role, "npc");
  assert.equal(sent.body, "New private notes");
});

test("a role change queued during an HP write is still applied after that reply", async () => {
  const { io, original, write, typed } = fixture("role-race");
  const npc = { ...original, role: "npc" };
  store.setState({ selected: npc });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  io.reply = async ({ patch, role }) => {
    assert.equal(role, undefined);
    started.resolve();
    await release.promise;
    return {
      ...npc,
      version: "v2",
      sheet: previewSheetPatch(npc.sheet, patch),
    };
  };
  const saving = write({
    sheet: { ...typed, hp: { ...typed.hp, current: 5 } },
  });
  await started.promise;
  const promote = write({ role: "pc" });
  assert.equal(store.getState().selected.role, "pc");
  release.resolve();
  await Promise.all([saving, promote]);
  assert.equal(await flushOpenEditors(), true);
  assert.equal(io.saved.role, "pc");
  assert.equal(io.saved.sheet.hp.current, 5);
  assert.equal(store.getState().selected.role, "pc");
});

test("Keep mine replays only the edited quantity when the host replaced another inventory row", async () => {
  const { id, io, original, write } = fixture("inventory-race");
  const kit = { id: "11111111", name: "Kit", qty: 1 };
  const staff = { id: "22222222", name: "Staff", qty: 1 };
  const rope = { id: "33333333", name: "Rope", qty: 1 };
  const sheet = { ...original.sheet, inventory: [staff, kit] };
  store.setState({ selected: { ...original, sheet } });
  io.saved = {
    ...original,
    version: "v2",
    sheet: { ...sheet, inventory: [{ ...kit, custom: "new" }, rope] },
  };
  acceptVersionedPatch(io);
  const next = readSheet5e(sheet);
  next.inventory[1].qty = 2;
  await write({ sheet: next });
  await write({ body: "Also keep these notes" });
  await store.getState().resolveConflict(id, "mine");
  assert.equal(await flushOpenEditors(), true);
  assert.deepEqual(io.sheetWrites[1].patch.changes, [
    {
      path: ["inventory"],
      value: [{ id: kit.id, qty: 2 }, { id: rope.id }],
    },
  ]);
  assert.deepEqual(io.saved.sheet.inventory, [
    { ...kit, custom: "new", qty: 2 },
    rope,
  ]);
  assert.equal(io.pageWrites[0].baseVersion, "v2+");
  assert.equal(io.saved.body, "Also keep these notes");
});

test("Keep mine never resurrects an inventory row the host removed while the GM edited it", async () => {
  const { id, io, original, write } = fixture("missing-row");
  const sheet = {
    ...original.sheet,
    inventory: [{ id: "11111111", name: "Kit", qty: 1 }],
  };
  store.setState({ selected: { ...original, sheet } });
  io.saved = { ...original, version: "v2", sheet: { ...sheet, inventory: [] } };
  acceptVersionedPatch(io);
  const next = readSheet5e(sheet);
  next.inventory[0].qty = 2;
  await write({ sheet: next });
  await store.getState().resolveConflict(id, "mine");
  assert.equal(await flushOpenEditors(), false);
  assert.equal(store.getState().conflicts[id], true);
  assert.match(store.getState().error, /inventory/);
  assert.equal(io.sheetWrites.length, 1);
  assert.deepEqual(io.saved.sheet.inventory, []);
  await store.getState().resolveConflict(id, "theirs");
  assert.equal(await flushOpenEditors(), true);
});

test("a tag conflict keeps fresh sheet data and does not replay a previously acknowledged body", async () => {
  const { id, io, original, write } = fixture("page-conflict");
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const save = storage.saveElement;
  storage.saveElement = async (input) => {
    if (input.baseVersion !== io.saved.version)
      throw Error("conflict: newer notes");
    if (input.baseVersion === "v1") {
      started.resolve();
      await release.promise;
      const reply = await save(input);
      // The host writes after the body save completed but before the next write.
      io.saved = {
        ...io.saved,
        version: "v3",
        body: "New notes",
        shared: false,
        sheet: { ...original.sheet, hp: { ...original.sheet.hp, current: 5 } },
      };
      return reply;
    }
    return save(input);
  };
  const body = write({ body: "Old notes" });
  await started.promise;
  const tags = write({ tags: ["new tag"] });
  release.resolve();
  await Promise.all([body, tags]);
  assert.equal(store.getState().conflicts[id], true);
  await store.getState().resolveConflict(id, "mine");
  assert.equal(await flushOpenEditors(), true);
  const last = io.pageWrites.at(-1);
  assert.equal(last.baseVersion, "v3");
  assert.deepEqual(last.tags, ["new tag"]);
  assert.equal(last.body, "New notes");
  assert.equal(last.extra.shared, false);
  assert.equal(last.extra.sheet.hp.current, 5);
  assert.equal(io.sheetWrites.length, 0);
});

test("keep mine never pays coins or amounts over what landed meanwhile", async () => {
  for (const [name, edit, landed, path] of [
    [
      "coins",
      (sheet) => ({ ...sheet, currency: { ...sheet.currency, gp: 3 } }),
      (sheet) => ({ ...sheet, currency: { ...sheet.currency, gp: 45 } }),
      "currency.gp",
    ],
    [
      "amount",
      (sheet) => ({
        ...sheet,
        inventory: sheet.inventory.map((r, i) => (i ? r : { ...r, qty: 90 })),
      }),
      (sheet) => ({
        ...sheet,
        inventory: sheet.inventory.map((r, i) => (i ? r : { ...r, qty: 80 })),
      }),
      "inventory",
    ],
  ]) {
    const { id, io } = fixture("both-" + name);
    io.reply = async () => {
      throw Error("conflict: another editor saved");
    };
    // Rows with IDs: older ones can't be matched at all.
    io.saved.sheet.inventory.forEach((row, i) => (row.id = "0000000" + i));
    const { saveElement } = store.getState();
    const base = readSheet5e(io.saved.sheet);
    await saveElement(id, { sheet: edit(base) });
    assert.equal(store.getState().conflicts[id], true);
    io.saved = { ...io.saved, version: "v2", sheet: landed(io.saved.sheet) };
    const writes = io.sheetWrites.length;
    await store.getState().resolveConflict(id, "mine");
    assert.equal(io.sheetWrites.length, writes, name + " was not written");
    assert.match(
      store.getState().error,
      new RegExp("Both copies changed " + path.replace(".", "\\.")),
    );
    await store.getState().resolveConflict(id, "theirs");
    store.setState({ error: null });
  }
});
