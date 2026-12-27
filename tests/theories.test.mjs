import assert from "node:assert/strict";
import test from "node:test";
import {
  CARD_STEP,
  TheoryBoard,
  applyEdit,
  freeSpot,
} from "../src/lib/theories/board.js";
import { loadModule } from "./load-module.mjs";
import { fakeHost } from "./theories-host.mjs";

const [
  model,
  panZoom,
  { findTool },
  { surfaceOf, hasPanel },
  { CREATABLE_KINDS, ELEMENT_KINDS },
  { storage, store },
] = await loadModule([
  "/src/features/theories/theory-model.ts",
  "/src/features/theories/pan-zoom.ts",
  "/src/features/agent/agent-tools.ts",
  "/src/features/plugins/surfaces.ts",
  "/src/lib/types.ts",
  "/tests/store-fixture.mjs",
]);

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A device at the table. `send` can lose requests or answers. */
function device(host, send = async (b, e) => host.answer(b, e)) {
  const board = new TheoryBoard({ send, sleep: async () => {} });
  board.receive({ plugins: [{ id: "theories" }], theories: host.frame() });
  return board;
}
async function started(send) {
  const host = fakeHost();
  host.answer(null, null);
  const board = device(host, send && ((b, e) => send(host, b, e)));
  return { host, board };
}
const texts = (rows) => rows.cards.map((card) => card.text);

test("there is no board until the host sends one, and none once it is off", () => {
  const board = new TheoryBoard({ send: async () => assert.fail() });
  assert.equal(board.snapshot.on, false);
  board.receive({ plugins: [{ id: "dice-tray" }] });
  assert.equal(board.start(), false);
  const host = fakeHost();
  board.receive({ plugins: [{ id: "theories" }], theories: host.frame() });
  assert.equal(board.snapshot.on, true);
  assert.equal(board.snapshot.board, null);
  board.receive({ plugins: [] });
  assert.equal(board.snapshot.on, false);
});

test("a card shows at once and keeps its key when the host names it", async () => {
  const { host, board } = await started();
  const key = board.write("  The mayor lies  ");
  assert.equal(board.snapshot.board.cards[0].text, "The mayor lies");
  assert.equal(board.snapshot.board.cards[0].by, "");
  await settle();
  const [card] = board.snapshot.board.cards;
  assert.equal(card.key, key);
  assert.notEqual(card.id, key);
  assert.equal(card.by, "Tam");
  assert.deepEqual(texts(host.rows), ["The mayor lies"]);
});

test("edits made before the host named their cards still find them", async () => {
  const { host, board } = await started();
  const a = board.write("a");
  const b = board.write("b");
  board.connect(a, b, "knows");
  board.move(b, 10.4, 20000);
  await settle();
  const [first, second] = host.rows.cards;
  assert.deepEqual([second.x, second.y], [10, 10000]);
  assert.equal(host.rows.threads.length, 1);
  assert.equal(host.rows.threads[0].from, first.id);
  assert.equal(host.rows.threads[0].to, second.id);
  assert.equal(board.snapshot.busy, false);
});

test("a lost request and a lost answer both end in one card", async () => {
  let n = 0;
  const { host, board } = await started(async (host, b, e) => {
    n += 1;
    if (n === 1) throw Error("never arrived");
    const answer = host.answer(b, e);
    if (n === 2) throw Error("answer lost");
    return answer;
  });
  board.write("once");
  await settle();
  assert.equal(n, 3);
  assert.deepEqual(texts(host.rows), ["once"]);
  assert.deepEqual(texts(board.snapshot.board), ["once"]);
  assert.equal(board.snapshot.error, null);
});

test("an edit cut off by a dropped connection is sent when it is back", async () => {
  let down = false;
  const { host, board } = await started(async (host, b, e) => {
    if (down) throw Error("offline");
    return host.answer(b, e);
  });
  down = true;
  board.write("in the tunnel");
  board.connected(false);
  await settle();
  assert.equal(board.snapshot.canEdit, false);
  assert.equal(board.write("not now"), null);
  assert.deepEqual(texts(board.snapshot.board), ["in the tunnel"]);
  // Someone else wrote meanwhile; the fresh copy has it.
  host.change((rows) => {
    rows.cards.push({ id: "other", text: "theirs", x: 1, y: 1, by: "Mira" });
    return rows;
  });
  down = false;
  board.receive({ delta: { reset: true }, theories: host.frame() });
  await settle();
  assert.deepEqual(texts(host.rows), ["theirs", "in the tunnel"]);
  assert.deepEqual(texts(board.snapshot.board), ["theirs", "in the tunnel"]);
  assert.equal(board.snapshot.canEdit, true);
});

test("a refused edit goes back to what the host has and says why", async () => {
  const { host, board } = await started();
  const kept = board.write("kept");
  await settle();
  const key = board.write("too much");
  board.connect(kept, key);
  assert.equal(board.snapshot.board.cards.length, 2);
  await settle();
  assert.deepEqual(texts(board.snapshot.board), ["kept"]);
  assert.deepEqual(board.snapshot.board.threads, []);
  assert.equal(board.snapshot.error, "The board is full.");
  // The thread hung on a card that never was: nobody asked for it.
  assert.equal(host.asked.filter((e) => e?.op === "addThread").length, 0);
  board.clearError();
  assert.equal(board.snapshot.error, null);
});

test("removing what someone else removed first is not an error", async () => {
  const { host, board } = await started();
  board.write("gone twice");
  await settle();
  const { id } = board.snapshot.board.cards[0];
  host.change(() => ({ cards: [], threads: [] }));
  board.remove(id);
  await settle();
  board.receive({ theories: host.frame() });
  assert.deepEqual(board.snapshot.board.cards, []);
  assert.equal(board.snapshot.error, null);
  assert.equal(board.snapshot.undo, null);
});

test("undo puts back this device's last removal, with its threads", async () => {
  const { board } = await started();
  const a = board.write("a");
  const b = board.write("b");
  board.connect(a, b, "knows");
  await settle();
  board.remove(board.snapshot.board.cards[0].id);
  assert.deepEqual(texts(board.snapshot.board), ["b"]);
  assert.deepEqual(board.snapshot.board.threads, []);
  await settle();
  assert.equal(board.snapshot.undo.card, true);
  assert.equal(board.undo(), true);
  await settle();
  assert.deepEqual(texts(board.snapshot.board), ["a", "b"]);
  assert.equal(board.snapshot.board.threads[0].label, "knows");
  assert.equal(board.snapshot.undo, null);
});

test("an older frame never undoes a newer answer", async () => {
  const { host, board } = await started();
  const old = host.frame();
  board.write("new");
  await settle();
  board.receive({ theories: old });
  assert.deepEqual(texts(board.snapshot.board), ["new"]);
  // Unless the socket began again: a restarted host counts afresh.
  board.receive({ delta: { reset: true }, theories: old });
  assert.deepEqual(texts(board.snapshot.board), []);
});

test("only the last place of a card is sent while an edit is on its way", async () => {
  const { host, board } = await started();
  board.write("walker");
  await settle();
  const { id } = board.snapshot.board.cards[0];
  for (const x of [1, 2, 3, 4]) board.move(id, x, 0);
  await settle();
  const moves = host.asked.filter((e) => e?.op === "moveCard").map((e) => e.x);
  assert.deepEqual(moves, [1, 4]);
});

test("a board that was deleted while open takes nothing with it", async () => {
  const { host, board } = await started();
  board.write("a");
  await settle();
  host.drop();
  board.receive({ theories: host.frame() });
  assert.equal(board.snapshot.on, true);
  assert.equal(board.snapshot.board, null);
  assert.equal(board.snapshot.undo, null);
  assert.equal(board.start(), true);
  await settle();
  assert.deepEqual(board.snapshot.board.cards, []);
});

test("a page is pinned once, and a read-only board takes nothing", async () => {
  const { host, board } = await started();
  const key = board.pin("mira");
  assert.equal(board.pin("mira"), key);
  await settle();
  assert.equal(board.pin("mira"), key);
  assert.equal(host.rows.cards.length, 1);
  host.readOnly = true;
  host.change((rows) => rows);
  board.receive({ theories: host.frame() });
  assert.equal(board.snapshot.canEdit, false);
  assert.equal(board.pin("other"), null);
});

test("new cards find room next to one another", () => {
  const cards = [];
  for (let i = 0; i < 200; i++) cards.push(freeSpot(cards));
  for (const [i, a] of cards.entries())
    for (const b of cards.slice(i + 1))
      assert.ok(
        Math.abs(a.x - b.x) >= CARD_STEP.x * 0.9 ||
          Math.abs(a.y - b.y) >= CARD_STEP.y * 0.9,
      );
  const corner = freeSpot([], { x: 0, y: 0 });
  assert.deepEqual(corner, { x: 0, y: 0 });
});

test("a thread to a card that is not there changes nothing", () => {
  const board = { cards: [{ id: "a", x: 1, y: 1 }], threads: [] };
  const thread = { op: "addThread", id: "t", from: "a", to: "b", label: "" };
  assert.equal(applyEdit(board, thread), board);
});

// ---- What goes on screen ----------------------------------------------------

const page = (id, name, extra = {}) => ({
  id,
  name,
  type: "character",
  tags: [],
  links: [],
  ...extra,
});
const PEOPLE = [
  { id: "mira", name: "Mira", gm: false },
  { id: "tam", name: "Tam", gm: false },
];

test("a pin whose page this device lacks is left out without a trace", () => {
  const rows = {
    cards: [
      { key: "a", id: "a", element: "known", x: 1, y: 1, by: "Tam" },
      { key: "b", id: "b", element: "not-here", x: 1, y: 1, by: "Mira" },
      { key: "c", id: "c", text: "<b>hm</b>\n[x](cf://element/k)", x: 1, y: 1 },
    ],
    threads: [
      { key: "t", id: "t", from: "a", to: "b", label: "SECRET", by: "Mira" },
      { key: "u", id: "u", from: "a", to: "c", label: "", by: "Mira" },
    ],
  };
  const shown = model.showBoard(rows, [page("known", "Harbourmaster")]);
  assert.deepEqual(
    shown.cards.map((c) => c.name),
    ["Harbourmaster", "<b>hm</b> [x](cf://element/k)"],
  );
  assert.deepEqual(
    shown.threads.map((t) => t.id),
    ["u"],
  );
  const [first, last] = shown.cards;
  assert.deepEqual(
    model.threadsOf(shown, last).map(({ other }) => other),
    [first],
  );
  assert.deepEqual(model.connectable(shown, first), []);
  assert.deepEqual(
    model.pinnable([page("known", "H"), page("new", "Salt")], shown, "sal"),
    [page("new", "Salt")],
  );
});

test("the GM's screen skips the rows Rust skips", () => {
  const board = {
    ...page("board", "What is going on?", { type: "theory" }),
    theory: {
      version: 1,
      for: "party",
      cards: [
        { id: "a", element: "ash", x: 1, y: 2, by: "mira", mood: "grim" },
        { id: "b", text: "Hm", x: 1, y: 2, by: "Jules" },
        { id: "b", text: "Twice", x: 1, y: 2, by: "Jules" },
        { id: "c", text: "Both", element: "ash", x: 1, y: 2 },
        { id: "d", text: "Off the board", x: 10001, y: 2 },
        { id: "e", text: "x".repeat(281), x: 1, y: 2 },
        { id: "f", text: "bell\u0007", x: 1, y: 2 },
        "not a card",
      ],
      threads: [
        { id: "t", from: "a", to: "b", label: "knows", by: "gone-player" },
        { id: "u", from: "a", to: "d", label: "" },
        { id: "v", from: "a", to: "a", label: "" },
        null,
      ],
    },
  };
  const rows = model.readBoard(board, PEOPLE);
  assert.deepEqual(
    rows.cards.map((c) => [c.id, c.by]),
    [
      ["a", "Mira"],
      ["b", "Jules"],
    ],
  );
  assert.deepEqual(
    rows.threads.map((t) => t.id),
    ["t"],
  );
  assert.equal(model.lockedNote(board), null);
  assert.match(
    model.lockedNote({ ...board, theory: { version: 2 } }),
    /can read it but not change/,
  );
  assert.equal(model.readBoard(page("x", "X"), PEOPLE), null);
});

test("the oldest party board is the one, whatever else is in the folder", () => {
  const theory = (id, createdAt, who = "party") =>
    page(id, id, { type: "theory", createdAt, theory: { for: who } });
  assert.equal(
    model.partyBoard([
      theory("later", "2026-02-01"),
      theory("mine", "2025-01-01", "mira"),
      theory("first", "2026-01-01"),
    ]).id,
    "first",
  );
  assert.equal(model.partyBoard([page("x", "X")]), null);
});

test("the GM is told who can see a pin that not everyone can", () => {
  const note = (extra) =>
    model.hiddenNote(extra && page("x", "X", extra), PEOPLE)?.note;
  assert.equal(note({ shared: true }), undefined);
  assert.equal(note({}), "No player can see this card.");
  assert.equal(
    note({ shared: true, audience: ["mira"] }),
    "Only Mira can see this card.",
  );
  assert.equal(
    note({ type: "note", author: "tam" }),
    "Only Tam can see this card.",
  );
  assert.match(note(null), /deleted/);
});

// ---- Panning and zooming ----------------------------------------------------

test("zooming holds the board under the pointer, within limits", () => {
  const view = { x: 30, y: -40, zoom: 0.8 };
  const at = { x: 200, y: 100 };
  const held = panZoom.toBoard(view, at);
  const near = panZoom.toBoard(panZoom.zoomAt(view, 1.7, at), at);
  assert.ok(Math.hypot(held.x - near.x, held.y - near.y) < 1e-6);
  assert.equal(panZoom.zoomAt(view, 99, at).zoom, panZoom.MAX_ZOOM);
  assert.equal(panZoom.zoomAt(view, 0.001, at).zoom, panZoom.MIN_ZOOM);
  const moved = panZoom.pinch(
    view,
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    [
      { x: 10, y: 5 },
      { x: 110, y: 5 },
    ],
  );
  assert.deepEqual(moved, { zoom: 0.8, x: 40, y: -35 });
});

test("fitting shows every card, and revealing moves no more than it must", () => {
  const size = { width: 800, height: 600 };
  const cards = [
    { x: 0, y: 0 },
    { x: 2000, y: 900 },
  ];
  const view = panZoom.fitView(cards, size);
  for (const card of cards) {
    const x = card.x * view.zoom + view.x;
    const y = card.y * view.zoom + view.y;
    assert.ok(x > 0 && x < 800 && y > 0 && y < 600);
  }
  assert.ok(panZoom.fitView([], size).zoom === 1);
  const flat = { x: 0, y: 0, zoom: 1 };
  assert.equal(panZoom.reveal(flat, { x: 400, y: 300 }, size), flat);
  const shifted = panZoom.reveal(flat, { x: 900, y: 300 }, size);
  assert.ok(shifted.x < 0 && shifted.y === 0);
});

// ---- The rest of the app ----------------------------------------------------

test("nobody makes a board from New, and the assistant writes none", async () => {
  assert.ok(ELEMENT_KINDS.some((k) => k.id === "theory"));
  assert.ok(!CREATABLE_KINDS.some((k) => k.id === "theory"));
  const writes = [];
  storage.createElement = async (...args) => writes.push(args);
  storage.saveElement = async (...args) => writes.push(args);
  storage.readElement = async (id) =>
    id === "board"
      ? { ...page(id, "What is going on?", { type: "theory" }), theory: {} }
      : { ...page(id, "Ash"), body: "", version: "1" };
  store.setState({ campaign: { id: "c", path: "folder" } });
  const create = findTool("create_element");
  assert.ok(
    !create.definition.input_schema.properties.kind.enum.includes("theory"),
  );
  for (const [tool, input] of [
    ["create_element", { kind: "theory", name: "Mine" }],
    ["create_element", { kind: "lore", name: "L", fields: { theory: {} } }],
    ["update_element", { id: "board", body: "Mine now" }],
    ["update_element", { id: "ash", fields: { theory: { version: 1 } } }],
    ["update_element", { id: "ash", fields: { theory: null } }],
  ])
    assert.match(await findTool(tool).run(input), /^INVALID_INPUT/);
  assert.deepEqual(writes, []);
  // Reading is fine.
  assert.ok(
    findTool(
      "list_elements",
    ).definition.input_schema.properties.kind.enum.includes("theory"),
  );
});

test("the plugin says which computers to update and opens no panel", () => {
  assert.equal(hasPanel("theories"), false);
  assert.match(
    surfaceOf("theories").where,
    /Update every computer that hosts this campaign\. On an older version, sharing the board’s page shows every pin to everyone\./,
  );
});
