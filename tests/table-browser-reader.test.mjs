import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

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

function reader() {
  const calls = [];
  const script = [
    scriptBetween("var draft = null;", "/** A sheet owner as a name:"),
    scriptBetween("function renderSheet(el)", "function h(tag, cls, text)"),
    scriptBetween(
      "function flushDraft(target, keepalive)",
      "// Switching apps",
    ),
  ].join("\n");
  const browser = runInNewContext(
    `${script}
    ({
      open(id, version, hp) {
        state.openId = id;
        renderSheet({ id, version, sheet: { hp } });
      },
      edit(hp) {
        draft.sheet.hp = hp;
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
            body: JSON.parse(input.body),
            version: input.headers["X-Base-Version"],
            accept: (version) =>
              resolve({ ok: true, json: async () => ({ version }) }),
            reject,
          });
        }),
      state: { token: "joined", openId: null },
      document: { createElement: () => ({}) },
      clone: structuredClone,
      sheetParts: (sheet) => sheet,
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
  assert.equal(calls[1].body.hp, 8);
  calls[1].accept("a2");
  await setImmediate();

  assert.equal(browser.current().id, "b");
  assert.equal(browser.current().sheet.hp, 11);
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
  assert.equal(browser.current().sheet.hp, 9);
  assert.equal(calls.length, 1);
  browser.retry();
  assert.equal(calls[1].path, "/api/elements/a/sheet");
  assert.equal(calls[1].body.hp, 9);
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
  assert.equal(browser.current().sheet.hp, 7);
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
