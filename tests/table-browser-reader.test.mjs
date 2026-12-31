import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

import { rebaseDraft, sheetPatch } from "../src/lib/sheet-edits.js";
import { characterCards } from "../src/lib/presence/card-sections.js";

const page = readFileSync(
  new URL("../src-tauri/web/player.html", import.meta.url),
  "utf8",
);

function scriptBetween(start, end) {
  const from = page.indexOf(start);
  const to = page.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `Cannot locate browser code at ${start}`);
  return page.slice(from, to);
}

function reader(host = { version: "a1", sheet: { hp: { current: 6 } } }) {
  const calls = [];
  const script = [
    scriptBetween("var draft = null;", "/** A sheet owner as a name:"),
    scriptBetween("function listsOf(sh)", "/** The data-key"),
    scriptBetween("function renderSheet(el)", "function h(tag, cls, text)"),
    scriptBetween(
      "function rebaseSheet(target, latest, sent)",
      "// Switching apps",
    ),
  ].join("\n");
  const browser = runInNewContext(
    `${script}
    ({
      open(id, version, hp, extra = {}) {
        state.openId = id;
        renderSheet({ id, version, sheet: { hp: {current: hp}, ...extra } });
      },
      edit(hp) {
        draft.sheet.hp.current = hp;
        draft.dirty = true;
      },
      retry() { flushDraft(draft); },
      current() { return draft; },
      reset() { resetSheetDrafts(); },
      pending(id) { return sheetDrafts.get(id); },
    });`,
    {
      api: (path, input) =>
        new Promise((resolve, reject) => {
          calls.push({
            path,
            method: input.method,
            body: JSON.parse(input.body),
            version: input.headers["X-Base-Version"],
            accept: (version, sheet) =>
              resolve({ ok: true, json: async () => ({ version, sheet }) }),
            refuse: (status) => resolve({ ok: false, status }),
            reject,
          });
        }),
      state: { token: "joined", openId: null },
      document: { createElement: () => ({}) },
      clone: structuredClone,
      sheetPatch,
      rebaseDraft,
      json: async () => host,
      newId: () => "01020304",
      isObj: (v) => !!v && typeof v === "object" && !Array.isArray(v),
      paintSheet() {},
      paintSaveState() {},
      saveStateTimer: null,
      clearTimeout,
    },
  );
  return { browser, calls };
}

test("a queued browser sheet edit follows its in-flight save after switching characters", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10);
  browser.edit(9);
  browser.retry();
  browser.edit(8);
  browser.open("b", "b0", 11);

  assert.equal(calls.length, 1);
  calls[0].accept("a1");
  await setImmediate();

  assert.equal(calls[1].path, "/api/elements/a/sheet");
  assert.equal(calls[1].version, "a1");
  assert.equal(calls[1].method, "PATCH");
  assert.deepEqual(calls[1].body, {
    version: 1,
    changes: [{ path: ["hp", "current"], value: 8 }],
  });
  calls[1].accept("a2");
  await setImmediate();

  assert.equal(browser.current().id, "b");
  assert.equal(browser.current().sheet.hp.current, 11);
  assert.equal(browser.pending("a"), undefined);
});

test("returning to a failed browser draft keeps its edits available for Retry", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10);
  browser.edit(9);
  browser.retry();
  browser.open("b", "b0", 11);
  calls[0].reject(new Error("Failed to fetch"));
  await setImmediate();

  browser.open("a", "a0", 10);
  assert.equal(browser.current().failed, true);
  assert.equal(browser.current().sheet.hp.current, 9);
  assert.equal(calls.length, 1);
  browser.retry();
  assert.equal(calls[1].path, "/api/elements/a/sheet");
  assert.deepEqual(calls[1].body, {
    version: 1,
    changes: [{ path: ["hp", "current"], value: 9 }],
  });
  calls[1].accept("a1");
  await setImmediate();
  assert.equal(browser.current().failed, false);
});

test("a browser sheet response from a previous session cannot write in a new session", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10);
  browser.edit(9);
  browser.retry();
  browser.edit(8);
  browser.reset();
  browser.open("a", "a-new", 7);
  calls[0].accept("a1");
  await setImmediate();

  assert.equal(calls.length, 1);
  assert.equal(browser.current().version, "a-new");
  assert.equal(browser.current().sheet.hp.current, 7);
});

test("a tap followed by undo is a no-op even while an earlier save is pending", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", null);
  browser.edit(0);
  browser.retry();
  browser.edit(1);
  browser.edit(0);
  calls[0].accept("a1");
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.changes, [
    { path: ["hp", "current"], value: 0 },
  ]);
  assert.equal(browser.current().dirty, false);
  assert.equal(browser.current().base.hp.current, 0);
});

test("a lost acknowledgement accepts matching host fields and adopts other host changes", async () => {
  const { browser, calls } = reader({
    version: "a2",
    sheet: { hp: { current: 8 }, speed: "35 ft." },
  });
  browser.open("a", "a0", 10, { speed: "30 ft." });
  browser.edit(8);
  browser.retry();
  calls[0].reject(new Error("Failed to fetch"));
  await setImmediate();
  browser.retry();
  calls[1].refuse(409);
  await setImmediate();
  const current = browser.current();
  assert.equal(current.failed, false);
  assert.equal(current.dirty, false);
  assert.equal(current.conflict, false);
  assert.equal(current.sheet.speed, "35 ft.");
  assert.equal(current.base.hp.current, 8);
  browser.edit(7);
  browser.retry();
  assert.equal(calls[2].version, "a2");
  assert.deepEqual(calls[2].body.changes, [
    { path: ["hp", "current"], value: 7 },
  ]);
});

test("a tap during a retry follows a matching host acknowledgement", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10);
  browser.edit(6);
  browser.retry();
  browser.edit(5);
  calls[0].refuse(409);
  await setImmediate();
  assert.equal(calls[1].version, "a1");
  assert.deepEqual(calls[1].body.changes, [
    { path: ["hp", "current"], value: 5 },
  ]);
});

test("a stale retry keeps the draft and fetches host values to compare", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10);
  browser.edit(8);
  browser.retry();
  calls[0].reject(new Error("Failed to fetch"));
  await setImmediate();
  browser.retry();
  calls[1].refuse(409);
  await setImmediate();
  assert.equal(browser.current().conflict, true);
  assert.equal(browser.current().sheet.hp.current, 8);
  assert.equal(browser.current().hostSheet.hp.current, 6);
  browser.retry();
  assert.equal(calls.length, 2);
});

test("an old host never receives a replacement PUT", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10);
  browser.edit(8);
  browser.retry();
  calls[0].refuse(405);
  await setImmediate();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(browser.current().dirty, true);
  assert.equal(browser.current().sheet.hp.current, 8);
  assert.match(browser.current().error, /update the host/i);
});

test("a legacy item kept after deleting its duplicate gets its ID once across queued edits", async () => {
  const { browser, calls } = reader();
  browser.open("a", "a0", 10, {
    inventory: [
      { id: "ff000001", name: "Mess Kit", qty: 1 },
      { name: "Mess Kit", qty: 1, custom: "keep" },
    ],
  });
  const current = browser.current();
  current.sheet.inventory.shift();
  current.dirty = true;
  browser.retry();
  const item = calls[0].body.changes[0].value[0];
  assert.equal(item._fromIndex, 1);
  current.sheet.inventory[0].qty = 2;
  current.dirty = true;
  calls[0].accept("a1", {
    inventory: [{ id: item.id, name: item.name, qty: 1, custom: item.custom }],
  });
  await setImmediate();
  assert.deepEqual(calls[1].body.changes, [
    {
      path: ["inventory"],
      value: [{ id: item.id, name: item.name, qty: 2, custom: "keep" }],
    },
  ]);
  calls[1].accept("a2");
  await setImmediate();
  assert.equal(current.dirty, false);
});

test("browser character shortcuts recheck current roster, assignment, and visibility", () => {
  const state = {
    token: "joined",
    offline: false,
    name: "Ari",
    you: "player:ari",
    playerId: "ari",
    roster: [{ key: "player:ari" }, { key: "player:bowen" }],
    elements: [
      {
        id: "scout",
        name: "Scout",
        type: "character",
        sheet: { owner: "ari" },
      },
    ],
  };
  const opened = [];
  const openCharacter = runInNewContext(
    `${scriptBetween("function availableCharacters()", "function renderRoster()")}
    openCharacter;`,
    {
      state,
      presenceModule: { characterCards },
      presence: { closeCard() {} },
      openElement: (id) => opened.push(id),
    },
  );
  const click = { detail: { key: "player:ari", id: "scout" } };
  openCharacter(click);
  state.elements[0].sheet.owner = "bowen";
  openCharacter(click);
  state.elements[0].sheet.owner = "ari";
  state.offline = true;
  openCharacter(click);
  state.offline = false;
  state.roster = [];
  openCharacter(click);
  state.roster = [{ key: "player:ari" }];
  state.elements = [];
  openCharacter(click);

  assert.deepEqual(opened, ["scout"]);
});

test("a browser hands the games what the table says about invitations", () => {
  const heard = [];
  const page = runInNewContext(
    `${scriptBetween("var games = null;", "function loadGames()")}
    ({
      feed: feedGames,
      waiting: () => gamesBacklog.length,
      load(games_) { games = games_; },
    });`,
    { state: {} },
  );
  const acks = [{ clientId: "invitation" }];
  const messageRules = { chat: "off" };
  // Nobody waits for an answer before the games are there, and every line of
  // chat has one: they would fill the queue and cost the page its socket.
  page.feed({ acks });
  assert.equal(page.waiting(), 0);
  page.feed({ messageRules });
  assert.equal(page.waiting(), 1);
  page.load({ receive: (frame) => heard.push(frame) });
  page.feed({ acks });
  assert.equal(heard.at(-1)?.acks, acks);
  page.feed({ messageRules });
  assert.equal(heard.at(-1)?.messageRules, messageRules);
});

test("a page at a number address says after a while that the GM may have moved", () => {
  const lose = (href) => {
    const { hostname, port, protocol } = new URL(href);
    const page = {
      state: { token: "seat", offline: true },
      notice: null,
      timers: [],
    };
    page.lost = runInNewContext(
      `${scriptBetween("var MOVED_AFTER_MS", "async function runTable(")}
      gmLost("seat");`,
      {
        state: page.state,
        location: { hostname, port, protocol },
        setNotice: (text) => (page.notice = text),
        setTimeout: (run, ms) => page.timers.push({ run, ms }),
      },
    );
    return page;
  };
  const says = (href) => {
    const page = lose(href);
    assert.equal(page.lost.text, "Lost the GM. Trying again…");
    assert.equal(page.timers[0].ms, 30000);
    page.timers[0].run();
    assert.equal(page.notice, page.lost.text);
    return page.notice;
  };
  assert.equal(
    says("http://192.168.1.20/"),
    "The GM may have changed network. Scan the new code or open forge.local.",
  );
  assert.match(
    says("http://192.168.1.20:47530/"),
    /open forge\.local:47530\.$/,
  );
  assert.match(says("https://192.168.1.20/"), /Scan the new code\.$/);
  // A name points to the new address by itself.
  for (const href of ["http://forge.local/", "https://gm.example/"])
    assert.equal(lose(href).timers.length, 0);
  // Back at the table, or away from it, before the time is up.
  for (const change of [{ offline: false }, { token: null }]) {
    const page = lose("http://192.168.1.20/");
    Object.assign(page.state, change);
    page.timers[0].run();
    assert.equal(page.notice, null);
  }
});
