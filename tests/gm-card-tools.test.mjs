import assert from "node:assert/strict";
import { test } from "node:test";

import {
  GM_ACTION_IDS,
  GM_TOOLS,
  gmToolsFor,
  playerIdOf,
  registerGmCardActions,
} from "../src/lib/gm-card-tools.js";
import {
  actionConfirm,
  actionLabel,
  cardActions,
  defineCardAction,
} from "../src/lib/presence/card-sections.js";

const CAVE = { id: "el-cave", name: "Goblin Cave" };

function hostTools(extra = {}) {
  return {
    host: true,
    remote: false,
    players: [
      { id: "ava", gm: false },
      { id: "gil", gm: true },
    ],
    element: CAVE,
    ...extra,
  };
}

const remoteTools = (extra = {}) =>
  hostTools({ host: false, remote: true, ...extra });

const ava = { key: "player:ava", name: "Ava", role: "player", state: "active" };
const gil = { key: "player:gil", name: "Gil", role: "gm", state: "active" };
const guest = {
  key: "guest:4b0c",
  name: "Wren",
  role: "guest",
  state: "active",
};
const host = {
  key: "host",
  name: "Game Master",
  role: "host",
  state: "active",
};

test("a roster key names a paired player only", () => {
  assert.equal(playerIdOf("player:ava"), "ava");
  assert.equal(playerIdOf("guest:player:ava"), null);
  assert.equal(playerIdOf("host"), null);
  assert.equal(playerIdOf("player:"), null);
  assert.equal(playerIdOf(undefined), null);
});

test("no tools without a GM window", () => {
  assert.deepEqual(gmToolsFor(ava, null), []);
  assert.deepEqual(gmToolsFor(ava, hostTools({ host: false })), []);
  assert.deepEqual(gmToolsFor(null, hostTools()), []);
});

test("the GM's own card, the host's and stale ones show none", () => {
  assert.deepEqual(gmToolsFor(host, hostTools()), []);
  assert.deepEqual(gmToolsFor({ ...ava, self: true }, hostTools()), []);
  assert.deepEqual(gmToolsFor({ ...gil, self: true }, remoteTools()), []);
  assert.deepEqual(gmToolsFor(host, remoteTools()), []);
  assert.deepEqual(gmToolsFor({ ...ava, stale: true }, remoteTools()), []);
});

test("hosting: a paired player can be shown things, made GM and removed", () => {
  assert.deepEqual(gmToolsFor(ava, hostTools()), [
    "show-to",
    "make-gm",
    "remove",
  ]);
});

test("hosting: a GM can lose the standing, and needs no Show to", () => {
  assert.deepEqual(gmToolsFor(gil, hostTools()), ["revoke-gm", "remove"]);
});

test("guests cannot be made GM", () => {
  assert.deepEqual(gmToolsFor(guest, hostTools()), ["show-to", "remove"]);
  // Even a guest whose opaque key happens to match a player id.
  const lookalike = { ...guest, key: "guest:ava" };
  assert.deepEqual(gmToolsFor(lookalike, hostTools()), ["show-to", "remove"]);
});

test("GM standing needs a paired record that agrees with the roster", () => {
  const stranger = { ...ava, key: "player:gone" };
  assert.deepEqual(gmToolsFor(stranger, hostTools()), ["show-to", "remove"]);
  // Granted a moment ago, the roster not caught up: neither is offered.
  const granted = hostTools({ players: [{ id: "ava", gm: true }] });
  assert.deepEqual(gmToolsFor(ava, granted), ["show-to", "remove"]);
  const revoked = hostTools({ players: [{ id: "gil", gm: false }] });
  assert.deepEqual(gmToolsFor(gil, revoked), ["remove"]);
});

test("someone with only the phone app cannot be made GM", () => {
  const players = [{ id: "ava", gm: false, playerApp: true }];
  assert.deepEqual(gmToolsFor(ava, hostTools({ players })), [
    "show-to",
    "remove",
  ]);
});

test("Show to needs a shared element open", () => {
  assert.deepEqual(gmToolsFor(ava, hostTools({ element: null })), [
    "make-gm",
    "remove",
  ]);
  assert.deepEqual(gmToolsFor(guest, hostTools({ element: null })), ["remove"]);
});

test("a remote GM gets only what /api/gm/call allows: never Remove", () => {
  assert.deepEqual(gmToolsFor(ava, remoteTools()), ["show-to", "make-gm"]);
  assert.deepEqual(gmToolsFor(gil, remoteTools()), ["revoke-gm"]);
  assert.deepEqual(gmToolsFor(guest, remoteTools()), ["show-to"]);
  assert.deepEqual(gmToolsFor(guest, remoteTools({ element: null })), []);
});

test("the card shows the registered actions for exactly those tools", () => {
  registerGmCardActions();
  registerGmCardActions(); // twice is harmless
  // Another feature's action is left alone.
  defineCardAction("other", { label: "Other", run: () => {} });
  const ids = (entry, tools) =>
    cardActions(entry, { state: (id) => (id === GM_TOOLS ? tools : undefined) })
      .map((a) => a.id)
      .filter((id) => id !== "other");
  const expect = (list) => list.map((tool) => GM_ACTION_IDS[tool]);
  for (const [entry, tools] of [
    [ava, hostTools()],
    [gil, hostTools()],
    [guest, hostTools()],
    [ava, remoteTools()],
    [guest, remoteTools({ element: null })],
    [{ ...ava, self: true }, hostTools()],
    [host, hostTools()],
    [ava, undefined],
  ]) {
    assert.deepEqual(
      ids(entry, tools),
      expect(gmToolsFor(entry, tools ?? null)),
    );
  }
});

function actionFor(tool, entry, tools) {
  const ctx = { state: (id) => (id === GM_TOOLS ? tools : undefined) };
  const action = cardActions(entry, ctx).find(
    (a) => a.id === GM_ACTION_IDS[tool],
  );
  assert.ok(action, tool + " should apply");
  return { action, ctx };
}

function run(action, entry, choice) {
  const sent = [];
  action.run(
    entry,
    { emit: (name, detail) => sent.push({ name, detail }) },
    choice,
  );
  return sent;
}

test("labels name the person, and the element for Show to", () => {
  registerGmCardActions();
  const tools = hostTools();
  const label = (tool, entry) => {
    const { action, ctx } = actionFor(tool, entry, tools);
    return actionLabel(action, entry, ctx);
  };
  assert.equal(label("show-to", ava), "Show “Goblin Cave” to Ava");
  assert.equal(label("make-gm", ava), "Make Ava a GM");
  assert.equal(label("revoke-gm", gil), "Revoke GM from Gil");
  assert.equal(label("remove", guest), "Remove Wren from the table");
});

test("destructive actions ask first, with Cancel taking the focus", () => {
  registerGmCardActions();
  const tools = hostTools();
  for (const [tool, entry] of [
    ["make-gm", ava],
    ["revoke-gm", gil],
    ["remove", ava],
    ["remove", guest],
  ]) {
    const { action, ctx } = actionFor(tool, entry, tools);
    const ask = actionConfirm(action, entry, ctx);
    assert.ok(ask, tool + " asks");
    assert.ok(ask.text.includes(entry.name));
    assert.equal(ask.choices.length, 1);
    assert.equal(ask.choices[0].danger, true, tool + " is marked destructive");
  }
  const { action, ctx } = actionFor("remove", guest, tools);
  assert.match(actionConfirm(action, guest, ctx).text, /need the code/);
  const paired = actionFor("remove", ava, tools);
  assert.match(
    actionConfirm(paired.action, ava, paired.ctx).text,
    /without the code/,
  );
});

test("Show to asks who, and keeps the element it asked about", () => {
  registerGmCardActions();
  const tools = hostTools();
  const { action, ctx } = actionFor("show-to", ava, tools);
  const ask = actionConfirm(action, ava, ctx);
  assert.deepEqual(
    ask.choices.map((c) => [c.id, c.label, c.value, c.danger]),
    [
      ["person", "Only Ava", CAVE.id, false],
      ["everyone", "Everyone", CAVE.id, false],
    ],
  );
  // The GM opens something else before answering: the asked one is shown.
  tools.element = { id: "el-other", name: "Other" };
  const [one] = run(action, ava, ask.choices[0]);
  assert.equal(one.name, "gm-show");
  assert.deepEqual(one.detail, {
    key: "player:ava",
    name: "Ava",
    element: CAVE.id,
    everyone: false,
  });
  const [all] = run(action, ava, ask.choices[1]);
  assert.equal(all.detail.everyone, true);
});

test("the actions emit what the page needs", () => {
  registerGmCardActions();
  const tools = hostTools();
  const make = actionFor("make-gm", ava, tools).action;
  assert.deepEqual(run(make, ava, { id: "yes" }), [
    {
      name: "gm-set-gm",
      detail: { key: "player:ava", name: "Ava", playerId: "ava", gm: true },
    },
  ]);
  const revoke = actionFor("revoke-gm", gil, tools).action;
  assert.equal(run(revoke, gil, { id: "yes" })[0].detail.gm, false);
  const remove = actionFor("remove", guest, tools).action;
  assert.deepEqual(run(remove, guest, { id: "yes" }), [
    {
      name: "gm-remove",
      detail: { key: "guest:4b0c", name: "Wren", guest: true },
    },
  ]);
});

test("a confirm that fails never lets its action through", () => {
  const ctx = { state: () => undefined };
  const throws = {
    id: "x",
    confirm: () => {
      throw new Error("no");
    },
  };
  assert.deepEqual(actionConfirm(throws, ava, ctx).choices, []);
  const nonsense = { id: "x", confirm: () => "yes" };
  assert.deepEqual(actionConfirm(nonsense, ava, ctx).choices, []);
  const bad = {
    id: "x",
    confirm: () => ({ text: "Sure?", choices: [{ id: 1 }] }),
  };
  assert.deepEqual(actionConfirm(bad, ava, ctx).choices, []);
  // No confirm, or one that answers null, runs at once.
  assert.equal(actionConfirm({ id: "x" }, ava, ctx), null);
  assert.equal(actionConfirm({ id: "x", confirm: () => null }, ava, ctx), null);
  // A label that throws falls back to the id.
  const label = {
    id: "x",
    label: () => {
      throw new Error("no");
    },
  };
  assert.equal(actionLabel(label, ava, ctx), "x");
});

test("Ask for a roll is for players, with a host that knows it", () => {
  assert.deepEqual(gmToolsFor(guest, hostTools({ rolls: true })), [
    "show-to",
    "ask-roll",
    "remove",
  ]);
  assert.ok(gmToolsFor(ava, remoteTools({ rolls: true })).includes("ask-roll"));
  for (const entry of [gil, host])
    assert.ok(
      !gmToolsFor(entry, hostTools({ rolls: true })).includes("ask-roll"),
    );
  assert.ok(!gmToolsFor(ava, hostTools()).includes("ask-roll"));
});
