import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const [model, graph, { findTool }, { holdPageForm, storage, store }] =
  await loadModule([
    "/src/features/bible/relation-model.ts",
    "/src/features/graph/graph-model.ts",
    "/src/features/agent/agent-tools.ts",
    "/tests/store-fixture.mjs",
  ]);

const page = (id, fields = {}) => ({
  id,
  type: "character",
  name: id[0].toUpperCase() + id.slice(1),
  tags: [],
  links: [],
  ...fields,
});
const row = (id, element, label, fields = {}) => ({
  id,
  element,
  label,
  ...fields,
});
const only = (rows, holder = "ivel") =>
  model.readRelations(page(holder, { relations: rows })).rows[0];
const draft = (fields) => ({
  element: "dara",
  label: "sister of",
  inverse: "",
  shared: false,
  ...fields,
});

test("rows are read tolerantly and counted when they cannot be", () => {
  const good = row("r1", "dara", " sister of ", { future: [1] });
  const { rows, unreadable, writable } = model.readRelations({
    relations: [
      good,
      "text",
      null,
      [],
      { element: "dara" },
      { label: "x", element: 4 },
      { label: "x", element: " " },
      row("r2", "dara", "two\nlines"),
      row("r3", "dara", "a".repeat(81)),
      row("r4", "dara", "ok", { inverse: "two\nlines" }),
      row("r5", "dara", "ok", { inverse: 7 }),
      row("r6", "dara", "é".repeat(80), { inverse: null, shared: "true" }),
    ],
  });
  assert.equal(unreadable, 10);
  assert.equal(writable, true);
  assert.deepEqual(
    rows.map((r) => [r.index, r.label, r.inverse, r.shared]),
    [
      [0, "sister of", null, false],
      [11, "é".repeat(80), null, false],
    ],
  );
  assert.equal(rows[0].raw, good);
  for (const relations of [undefined, null])
    assert.deepEqual(model.readRelations({ relations }), {
      rows: [],
      unreadable: 0,
      writable: true,
    });
  assert.equal(model.readRelations({ relations: "x" }).writable, false);
  assert.equal(model.writeRelation("x", draft(), null), null);
});

test("both ends read the relation, by ID and never by a guess", () => {
  const ivel = page("ivel", {
    relations: [
      row("r1", "dara", "sister of", { inverse: "brother of" }),
      row("r2", "dara", "owes money to"),
      row("r3", "ivel", "sister of"),
      row("r4", "gone", "serves"),
    ],
  });
  const dara = page("dara", { name: "Dara the Elder" });
  // A page with the same name is another page.
  const twin = page("twin", { name: "Dara the Elder" });
  const incoming = model.incomingRelations([ivel, dara, twin], "dara");
  assert.deepEqual(
    incoming.map(({ source, relation }) =>
      model.inverseSentence(relation, source.name, dara.name),
    ),
    [
      "Dara the Elder · brother of · Ivel",
      "Ivel · owes money to · Dara the Elder",
    ],
  );
  assert.deepEqual(model.incomingRelations([ivel, dara, twin], "twin"), []);
  assert.deepEqual(model.incomingRelations([ivel], "ivel"), []);

  const pages = new Map([ivel, dara, twin].map((p) => [p.id, p]));
  const { rows } = model.readRelations(ivel);
  const states = (trash) =>
    rows.map((r) => model.relationTarget(r, "ivel", pages, trash).state);
  assert.deepEqual(states([]), ["open", "open", "self", "missing"]);
  assert.deepEqual(states([{ id: "gone", name: "Court" }]).at(-1), "deleted");
});

test("players see both ends of what they were sent and nothing else", () => {
  const list = [
    page("ivel", {
      relations: [
        { element: "dara", label: "sister of", inverse: "brother of" },
        { element: "court", label: "serves" },
        { element: "ivel", label: "is" },
      ],
    }),
    page("dara"),
    page("court"),
  ];
  const seen = (pages, id) =>
    model
      .playerRelations(pages, id)
      .map((r) => [r.text, r.page.id, r.otherFirst]);
  assert.deepEqual(seen(list, "ivel"), [
    ["sister of", "dara", false],
    ["serves", "court", false],
  ]);
  assert.deepEqual(seen(list, "dara"), [["brother of", "ivel", false]]);
  assert.deepEqual(seen(list, "court"), [["serves", "ivel", true]]);
  // Withdrawing the source takes the target's side with it.
  assert.deepEqual(seen(list.slice(1), "dara"), []);
  assert.deepEqual(seen(list.slice(0, 1), "ivel"), []);
  assert.deepEqual(seen(list.slice(1), "ivel"), []);
});

test("the GM reads why a shared relation is held back", () => {
  const shared = { shared: true };
  const reason = (source, target, fields = shared, open) =>
    model.heldBack(
      only([row("r", "dara", "sister of", fields)]),
      page("ivel", source),
      { state: "open", page: page("dara", target) },
      open,
    );
  assert.equal(reason({}, {}, {}), null);
  assert.equal(reason(shared, shared), null);
  assert.equal(reason(shared, {}), "Shared, but Dara’s page is private.");
  assert.equal(reason({}, shared), "Shared, but this page is private.");
  assert.equal(
    reason({}, shared, shared, "target"),
    "Shared, but Ivel’s page is private.",
  );
  assert.equal(
    reason(shared, {}, shared, "target"),
    "Shared, but this page is private.",
  );
  // Kinds and keys the host refuses, whatever their sharing says.
  assert.match(reason(shared, { ...shared, type: "secret" }), /is private/);
  assert.match(reason({ ...shared, theory: null }, shared), /is private/);
  assert.match(reason(shared, { ...shared, audience: null }), /is private/);
  assert.match(reason(shared, shared, { ...shared, audience: ["a"] }), /named/);
  assert.match(reason(shared, shared, { ...shared, audience: null }), /named/);
  assert.equal(reason(shared, shared, { ...shared, audience: [] }), null);
  assert.match(reason({ ...shared, type: "map", fog: {} }, shared), /fog/);
  const to = (...audience) => ({ ...shared, audience });
  assert.match(reason(to("a"), to("b")), /no player can open both/);
  assert.match(reason(to("a", "b"), to("b")), /^Only players who can open/);
  assert.match(reason(shared, to("b")), /^Only players who can open/);
  assert.match(reason({ type: "note", author: "a" }, shared), /author/);
  const relation = only([row("r", "dara", "x", shared)]);
  for (const target of [
    { state: "missing" },
    { state: "deleted", name: "Dara" },
    { state: "self" },
  ])
    assert.match(
      model.heldBack(relation, page("ivel", shared), target),
      /^Shared, but/,
    );
});

test("editing a row keeps its neighbours, order and unknown keys", () => {
  const rows = [
    "malformed",
    row("r1", "dara", "sister of", { inverse: "sister of", future: { a: 1 } }),
    { element: "court", label: "written by hand" },
  ];
  const before = JSON.stringify(rows);
  const list = model.readRelations({ relations: rows });
  const edited = model.writeRelation(
    rows,
    draft({ element: "court", label: " serves ", shared: true }),
    list.rows[0],
  );
  assert.deepEqual(edited, [
    "malformed",
    {
      id: "r1",
      element: "court",
      label: "serves",
      future: { a: 1 },
      shared: true,
    },
    rows[2],
  ]);
  // A hand-written row gets its ID when it is edited.
  const named = model.writeRelation(rows, draft(), list.rows[1], () => "new");
  assert.deepEqual(named[2], {
    element: "dara",
    label: "sister of",
    id: "new",
  });
  // So does a copy of another row.
  const copies = [row("same", "dara", "a"), row("same", "dara", "b")];
  const copy = model.readRelations({ relations: copies }).rows[1];
  assert.equal(
    model.writeRelation(copies, draft(), copy, () => "new")[1].id,
    "new",
  );
  const added = model.writeRelation(undefined, draft(), null, () => "new");
  assert.deepEqual(added, [{ id: "new", element: "dara", label: "sister of" }]);

  // The row moved, or is no longer what the form opened.
  assert.equal(
    model.writeRelation(rows.slice(1), draft(), list.rows[0])[0].id,
    "r1",
  );
  assert.equal(model.writeRelation([rows[0]], draft(), list.rows[0]), null);
  assert.deepEqual(model.removeRelation(rows, list.rows[0]).relations, [
    rows[0],
    rows[2],
  ]);
  assert.equal(model.removeRelation([], list.rows[0]), null);
  const last = [rows[1]];
  assert.deepEqual(
    model.removeRelation(
      last,
      model.readRelations({ relations: last }).rows[0],
    ),
    { relations: undefined },
  );
  assert.equal(JSON.stringify(rows), before);
});

test("the form refuses what the host would withhold and warns of a repeat", () => {
  const problem = (fields) => model.draftProblem(draft(fields), "ivel");
  assert.equal(problem({}), null);
  assert.match(problem({ label: " " }), /how the pages/);
  assert.match(problem({ element: "" }), /Choose/);
  assert.match(problem({ element: "ivel" }), /itself/);
  assert.match(problem({ label: "a".repeat(81) }), /80/);
  assert.match(problem({ inverse: "a".repeat(81) }), /80/);

  const rows = [row("r1", "dara", "Sister of", { inverse: "brother of" })];
  const ivel = page("ivel", { relations: rows });
  const dara = page("dara");
  assert.equal(model.alreadyRelated(draft(), ivel, dara, null), true);
  assert.equal(model.alreadyRelated(draft(), ivel, dara, only(rows)), false);
  const other = draft({ label: "enemy of" });
  assert.equal(model.alreadyRelated(other, ivel, dara, null), false);
  // The same relation, already written from the other page.
  const back = draft({ element: "ivel", label: "brother of" });
  assert.equal(model.alreadyRelated(back, dara, ivel, null), true);
});

test("the campaign's own pairs are offered first, once each", () => {
  const used = [
    ["sister of", "brother of"],
    ["sister of", "sister of"],
    ["sister of", "sister of"],
    ["serves", "is served by"],
    ["haunts", undefined],
  ].map(([label, inverse], i) => row("r" + i, "dara", label, { inverse }));
  const pairs = model.suggestedPairs([page("ivel", { relations: used })]);
  const other = (label) => pairs.filter((p) => p.label === label);
  assert.deepEqual(other("sister of"), [
    { label: "sister of", inverse: "sister of" },
  ]);
  assert.deepEqual(other("serves"), [
    { label: "serves", inverse: "is served by" },
  ]);
  assert.equal(other("parent of")[0].inverse, "child of");
  assert.equal(other("ally of")[0].inverse, "ally of");
  assert.deepEqual(other("haunts"), []);
});

test("two edits of one list are merged by row", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => row(id, "dara", id));
  const merge = model.mergeRelations;
  const base = [a, b];
  // Each side added one.
  const d = row("d", "dara", "d");
  assert.deepEqual(merge(base, [a, b, c], [a, b, d]), [a, b, d, c]);
  assert.deepEqual(merge(undefined, [c], [d]), [d, c]);
  // The answer was lost: the row is there already, once.
  assert.deepEqual(merge(base, [a, b, c], [a, b, c]), [a, b, c]);
  assert.deepEqual(merge(base, [a, b, c], [a, b, c, d]), [a, b, c, d]);
  // No edit here: whatever is on disk stays.
  assert.deepEqual(merge(base, base, [d]), [d]);
  assert.equal(merge(base, base, undefined), undefined);
  // Removed on either side, and by both.
  assert.deepEqual(merge(base, [a], [a, b, d]), [a, d]);
  assert.deepEqual(merge(base, [a, b, c], [b]), [b, c]);
  assert.equal(merge([a], undefined, []), undefined);
  // Edited here and removed there, or the reverse: the edit is kept.
  const a2 = { ...a, label: "a2" };
  assert.deepEqual(merge(base, [a2, b], [b]), [b, a2]);
  assert.deepEqual(merge(base, [b], [a2, b]), [a2, b]);
  // Rows nobody can identify are neither dropped nor doubled.
  const odd = [null, "x", "x", { label: "hand" }];
  assert.deepEqual(merge(odd, [...odd, c], [...odd, d]), [...odd, d, c]);
  // Not a list on disk: leave it to the GM.
  assert.equal(merge(base, [a], "broken"), "broken");

  // Sharing always goes with the words it was ticked for.
  const theirs = { ...a, label: "secretly serves", note: "theirs" };
  const mine = { ...a, shared: true };
  assert.deepEqual(merge([a], [mine], [theirs]), [{ ...mine, note: "theirs" }]);
});

// ---- The store: two GMs, conflicts and lost answers --------------------------

/** One file on a host that checks versions, as `save` in `elements.rs`. */
function host(t, fields = {}) {
  const file = {
    page: page("ivel", { body: "Text", version: "v0", ...fields }),
  };
  let count = 0;
  const write = (change) => {
    file.page = { ...file.page, ...change, version: `v${++count}` };
  };
  const calls = [];
  // "lost" writes the file and loses the answer; "down" never arrives.
  const network = [];
  t.mock.method(storage, "saveElement", async (input) => {
    calls.push(input);
    const fault = network.shift();
    if (fault === "down") throw new Error("offline");
    if (
      input.baseVersion !== undefined &&
      input.baseVersion !== file.page.version
    )
      throw new Error("conflict: element ivel changed on disk");
    const { type, id, links } = file.page;
    const { name, body, tags, extra } = input;
    file.page = {
      id,
      type,
      links,
      name,
      body,
      tags,
      ...structuredClone(extra),
    };
    write({});
    if (fault === "lost") throw new Error("connection reset");
    return structuredClone(file.page);
  });
  t.mock.method(storage, "readElement", async () => structuredClone(file.page));
  t.mock.method(storage, "listElements", async () => [
    structuredClone(file.page),
  ]);
  t.mock.method(storage, "listTrash", async () => []);
  store.setState({
    campaign: { id: "campaign", path: "folder", name: "Table" },
    selected: structuredClone(file.page),
    selectedId: "ivel",
    paneIds: [],
    loaded: {},
    elements: [structuredClone(file.page)],
    conflicts: {},
    saveStates: {},
    error: null,
  });
  return { file, write, calls, network };
}
const mine = row("mine", "dara", "sister of", { future: 1 });
const theirs = row("theirs", "court", "secretly serves", { shared: false });
const save = (relations) => store.getState().saveElement("ivel", { relations });

for (const type of ["character", "location"]) {
  test(`keep mine keeps the other GM's relation on a ${type}`, async (t) => {
    const { file, write } = host(t, { type });
    write({ relations: [theirs] });
    await save([mine]);
    assert.equal(store.getState().conflicts.ivel, true);
    assert.deepEqual(file.page.relations, [theirs]);
    await store.getState().resolveConflict("ivel", "mine");
    assert.deepEqual(file.page.relations, [theirs, mine]);
    assert.deepEqual(store.getState().selected.relations, [theirs, mine]);
    // Later saves start from the merged list.
    await store.getState().saveElement("ivel", { body: "More" });
    assert.deepEqual(file.page.relations, [theirs, mine]);
    assert.equal(file.page.body, "More");
  });

  test(`a text edit kept over a new relation on a ${type} keeps both`, async (t) => {
    const { file, write } = host(t, { type });
    write({ relations: [theirs] });
    await store.getState().saveElement("ivel", { body: "Mine" });
    await store.getState().resolveConflict("ivel", "mine");
    assert.equal(file.page.body, "Mine");
    assert.deepEqual(file.page.relations, [theirs]);
  });

  test(`a lost answer and a retry write a ${type}'s relation once`, async (t) => {
    const { file, network, write } = host(t, { type });
    network.push("lost");
    await save([mine]);
    assert.equal(store.getState().saveStates.ivel, "failed");
    assert.deepEqual(store.getState().selected.relations, [mine]);
    // Retry meets its own earlier write as a conflict.
    await store.getState().saveElement("ivel", {});
    assert.deepEqual(file.page.relations, [mine]);
    write({ relations: [mine, theirs] });
    await store.getState().resolveConflict("ivel", "mine");
    assert.deepEqual(file.page.relations, [mine, theirs]);
  });
}

test("a save that never arrived is retried whole", async (t) => {
  const { file, network, calls } = host(t);
  network.push("down");
  await save([mine]);
  assert.equal(file.page.relations, undefined);
  await store.getState().saveElement("ivel", {});
  assert.deepEqual(file.page.relations, [mine]);
  assert.equal(calls.length, 2);
  // Removing the last row removes the key.
  await save(undefined);
  assert.equal("relations" in calls[2].extra, false);
});

test("a second conflict while resolving the first still keeps every row", async (t) => {
  const { file, write } = host(t, { type: "location" });
  write({ relations: [theirs] });
  await save([mine]);
  const read = storage.readElement;
  const late = row("late", "dara", "ally of");
  t.mock.method(storage, "readElement", async (id) => {
    const latest = await read(id);
    if (!file.page.relations.includes(late))
      write({ relations: [...file.page.relations, late] });
    return latest;
  });
  await store.getState().resolveConflict("ivel", "mine");
  assert.equal(store.getState().conflicts.ivel, true);
  await store.getState().resolveConflict("ivel", "mine");
  assert.deepEqual(file.page.relations, [theirs, late, mine]);
});

test("taking their version drops only this edit", async (t) => {
  const { file, write } = host(t);
  write({ relations: [theirs] });
  await save([mine]);
  await store.getState().resolveConflict("ivel", "theirs");
  assert.deepEqual(store.getState().selected.relations, [theirs]);
  await store.getState().saveElement("ivel", { body: "After" });
  assert.deepEqual(file.page.relations, [theirs]);
});

test("an open form keeps the page still until it closes", async (t) => {
  const { write } = host(t);
  const first = holdPageForm("ivel");
  const second = holdPageForm("ivel");
  write({ body: "Theirs" });
  const body = async () => {
    await store.getState().reloadElement("ivel", true);
    return store.getState().selected.body;
  };
  assert.equal(await body(), "Text");
  first();
  assert.equal(await body(), "Text");
  second();
  assert.equal(await body(), "Theirs");
});

// ---- The assistant -----------------------------------------------------------

test("the assistant reads relations and cannot write or share them", async (t) => {
  const ivel = page("ivel", {
    body: "",
    shared: true,
    relations: [
      row("row-1", "dara", "sister of", { shared: true }),
      row("row-2", "court", "secretly serves", { inverse: "served by" }),
      row("row-3", "gone", "founded"),
      "broken",
    ],
  });
  const all = [ivel, page("dara", { shared: true }), page("court")];
  store.setState({
    elements: all,
    trash: [{ id: "gone", name: "Old Guild" }],
    campaign: { id: "campaign", path: "folder" },
  });
  t.mock.method(storage, "readElement", async (id) => ({
    ...all.find((e) => e.id === id),
    body: "",
  }));
  const written = t.mock.fn(async () => ivel);
  t.mock.method(storage, "saveElement", written);
  t.mock.method(storage, "createElement", written);
  const text = await findTool("read_element").run({ id: "ivel" });
  assert.match(text, /Ivel · sister of · Dara .*\[shared with players\]/);
  assert.match(text, /secretly serves · Court .*\[private, GM only\]/);
  assert.match(text, /founded · Old Guild \(recently deleted\)/);
  assert.match(text, /1 could not be read/);
  assert.doesNotMatch(text, /row-1|"relations"/);
  const court = await findTool("read_element").run({ id: "court" });
  assert.match(court, /Court · served by · Ivel .*\[private, GM only\]/);

  for (const relations of [[], null, [row("x", "dara", "x", { shared: true })]])
    for (const [tool, input] of [
      ["update_element", { id: "court", fields: { relations } }],
      ["update_element", { id: "court", body: "x", fields: { relations } }],
      ["create_element", { kind: "lore", name: "New", fields: { relations } }],
    ])
      assert.match(
        await findTool(tool).run(input),
        /^INVALID_INPUT: Only the GM/,
      );
  assert.equal(written.mock.callCount(), 0);
});

// ---- The graph ---------------------------------------------------------------

test("one line per pair carries every connection, relations first", () => {
  const pages = [
    page("ivel", {
      links: ["dara", "court"],
      relations: [
        row("1", "dara", "sister of", { inverse: "Sister of" }),
        row("2", "court", "secretly serves", { inverse: "secretly served by" }),
        row("3", "court", "owes money to"),
        row("4", "gone", "x"),
        row("5", "ivel", "x"),
      ],
    }),
    page("dara", { links: ["ivel"] }),
    page("court"),
    page("night", { type: "session", arc: "arc" }),
    page("arc", { type: "arc" }),
  ];
  const { nodes, edges } = graph.buildGraph(pages);
  assert.equal(edges.length, 3);
  const [sisters, serves, arc] = edges;
  assert.deepEqual([sisters.kind, sisters.arrow], ["relation", null]);
  assert.deepEqual([serves.kind, serves.arrow], ["relation", "court"]);
  assert.deepEqual([arc.kind, arc.arrow], ["arc", null]);
  assert.equal(nodes.find((n) => n.id === "ivel").degree, 2);
  const nameOf = (id) => pages.find((p) => p.id === id).name;
  assert.deepEqual(graph.describeEdge(serves, nameOf), [
    "Ivel · secretly serves · Court",
    "Ivel · owes money to · Court",
    "@ link",
  ]);
  assert.equal(
    graph.edgeLabel(serves, "ivel"),
    "secretly serves / owes money to",
  );
  assert.equal(
    graph.edgeLabel(serves, "court"),
    "secretly served by / owes money to",
  );
  assert.equal(graph.edgeLabel(arc, "arc"), "");
  assert.deepEqual(graph.connectionsOf(edges, "arc"), [
    { other: "night", words: "session in arc" },
  ]);

  const related = graph.buildGraph(pages, true);
  assert.deepEqual(
    related.edges.map((e) => e.b),
    ["dara", "court"],
  );
  assert.equal(related.nodes.find((n) => n.id === "arc").degree, 0);

  // Relations running both ways have no arrow.
  pages[2].relations = [row("6", "ivel", "protects")];
  assert.equal(graph.buildGraph(pages).edges[1].arrow, null);
});

test("a large campaign's graph is built in a moment", () => {
  const count = 5000;
  const pages = Array.from({ length: count }, (_, i) =>
    page("p" + i, {
      links: ["p" + ((i + 7) % count)],
      relations: [
        row("r" + i, "p" + ((i * 31) % count), "serves", { inverse: "led by" }),
      ],
    }),
  );
  const start = performance.now();
  assert.ok(graph.buildGraph(pages).edges.length > count);
  assert.ok(performance.now() - start < 1000);
});
