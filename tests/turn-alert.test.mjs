import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import {
  SETTLE_MS,
  TurnAlerts,
  hiddenTurn,
  readTurn,
} from "../src/lib/turn-alert.js";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => {
  mock.timers.reset();
  delete globalThis.localStorage;
});

const row = (name, over = {}) => ({
  id: "c-" + name,
  element: "p-" + name,
  name,
  initiative: null,
  ...over,
});
const fight = (rows, turn = 0, over = {}) => ({
  id: "e1",
  type: "encounter",
  status: "running",
  round: 1,
  turn,
  combatants: rows,
  ...over,
});
const PARTY = [row("Ayla"), row("Goblin"), row("Bram"), row("Cato")];

/** One player's device. `own` names their characters. */
function device(...own) {
  const buzzes = [];
  const alerts = new TurnAlerts({ buzz: (kind) => buzzes.push(kind) });
  const mine = (id) => own.some((name) => id === "p-" + name);
  const send = (list, { reset = false, ...frame } = {}) =>
    alerts.receive({ delta: { reset }, ...frame }, [].concat(list), mine);
  const wait = (ms = SETTLE_MS) => mock.timers.tick(ms);
  return {
    alerts,
    buzzes,
    send,
    wait,
    says: () => alerts.alert?.text ?? null,
    /** Sits down at a table where this is already going on. */
    join(list) {
      send(list, { reset: true });
      wait();
      assert.deepEqual(buzzes, [], "sitting down must not buzz");
    },
  };
}

const names = (state) => ({
  up: state.up.map((r) => r.name),
  next: state.next?.name ?? null,
});

test("who is up and who is next, wrapping and skipping the downed", () => {
  const at = (turn, rows = PARTY) => names(readTurn(fight(rows, turn)));
  assert.deepEqual(at(0), { up: ["Ayla"], next: "Goblin" });
  assert.deepEqual(at(3), { up: ["Cato"], next: "Ayla" });
  const down = PARTY.map((r) =>
    r.name === "Goblin" || r.name === "Ayla" ? { ...r, down: true } : r,
  );
  assert.deepEqual(at(3, down), { up: ["Cato"], next: "Bram" });
  // Somebody who drops on their own turn is told nothing.
  assert.deepEqual(at(0, down), { up: [], next: "Bram" });
  assert.deepEqual(at(0, [row("Ayla")]), { up: ["Ayla"], next: null });
  assert.deepEqual(at(0, []), { up: [], next: null });
  // A file written by hand: out of range, as text, or with no turn at all.
  assert.deepEqual(at(99), { up: ["Cato"], next: "Ayla" });
  assert.deepEqual(at("2"), { up: ["Bram"], next: "Cato" });
  assert.deepEqual(at(undefined), { up: ["Ayla"], next: "Goblin" });
});

test("ties act together, and nobody who is up is also next", () => {
  const tied = [
    row("Ayla", { initiative: 15 }),
    row("Bram", { initiative: "15" }),
    row("Goblin", { initiative: 15, down: true }),
    row("Cato", { initiative: 9 }),
  ];
  for (const turn of [0, 1])
    assert.deepEqual(names(readTurn(fight(tied, turn))), {
      up: ["Ayla", "Bram"],
      next: "Cato",
    });
  const all = tied.map((r) => ({ ...r, initiative: 7, down: false }));
  assert.deepEqual(names(readTurn(fight(all, 1))), {
    up: ["Ayla", "Bram", "Goblin", "Cato"],
    next: null,
  });
  // Blank initiatives are not a tie.
  assert.deepEqual(names(readTurn(fight(PARTY))).up, ["Ayla"]);
});

test("ties agree with the encounter panel", async () => {
  const { loadModule } = await import("./load-module.mjs");
  const model = await loadModule("/src/features/encounters/encounter-model.ts");
  const rows = [
    row("A", { initiative: 12 }),
    row("B", { initiative: 12, down: true }),
    row("C", { initiative: 12 }),
    row("D", { initiative: 3 }),
  ];
  for (const turn of [0, 2, 3]) {
    const e = fight(rows, turn);
    assert.deepEqual(
      new Set(readTurn(e).up.map((r) => r.id)),
      model.actingNow(model.readEncounter(e)),
    );
    if (turn === 0) continue; // The panel steps through a tie one by one.
    const after = model.nextTurn(model.readEncounter(e));
    assert.equal(readTurn(e).next.id, after.combatants[after.turn].id);
  }
});

test("only a running encounter counts", () => {
  for (const over of [
    { status: "planned" },
    { status: "done" },
    { status: undefined },
    { type: "session" },
  ])
    assert.equal(readTurn(fight(PARTY, 0, over)), null);
  const bram = device("Bram");
  bram.join(fight(PARTY, 2));
  assert.equal(bram.says(), "You’re up, Bram");
  bram.send(fight(PARTY, 2, { status: "done" }));
  assert.equal(bram.says(), null);
});

test("next, then up, each with one buzz", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  assert.equal(bram.says(), null);
  bram.send(fight(PARTY, 1));
  assert.equal(bram.says(), "You’re next, Bram", "the banner does not wait");
  assert.deepEqual(bram.buzzes, []);
  bram.wait();
  assert.deepEqual(bram.buzzes, ["next"]);
  bram.send(fight(PARTY, 2));
  bram.wait();
  assert.equal(bram.says(), "You’re up, Bram");
  assert.deepEqual(bram.buzzes, ["next", "turn"]);
  bram.send(fight(PARTY, 3));
  assert.equal(bram.says(), null);
});

test("five quick clicks give one buzz, for where they stop", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  for (const [turn, round] of [
    [1, 1],
    [2, 1],
    [3, 1],
    [0, 2],
    [1, 2],
  ]) {
    bram.send(fight(PARTY, turn, { round }));
    bram.wait(150);
  }
  assert.deepEqual(bram.buzzes, []);
  bram.wait();
  assert.deepEqual(bram.buzzes, ["next"]);
});

test("Back and forward again in a round does not repeat it", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 1));
  for (const turn of [2, 1, 2, 3, 2]) {
    bram.send(fight(PARTY, turn));
    bram.wait();
  }
  assert.deepEqual(bram.buzzes, ["turn"]);
  bram.send(fight(PARTY, 2, { round: 2 }));
  bram.wait();
  assert.deepEqual(bram.buzzes, ["turn", "turn"]);
});

test("other edits change nothing, even while a buzz is waiting", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  bram.send(fight(PARTY, 2));
  bram.wait(400);
  const edited = PARTY.map((r) => ({
    ...r,
    conditions: ["prone"],
    pos: [1, 2],
  }));
  bram.send(fight(edited, 2));
  bram.alerts.receive({ roster: [] }, [], () => false);
  bram.wait(300);
  assert.deepEqual(bram.buzzes, ["turn"]);
  // Reordered, with the turn still on the same combatant.
  bram.send(fight([PARTY[2], PARTY[0], PARTY[3], PARTY[1]], 0));
  bram.send(
    fight(
      PARTY.map((r) => ({ ...r, name: r.name + "!" })),
      2,
    ),
  );
  bram.wait();
  assert.deepEqual(bram.buzzes, ["turn"]);
});

test("removing whoever acts moves the alert on", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 1));
  assert.equal(bram.says(), "You’re next, Bram");
  bram.send(
    fight(
      PARTY.filter((r) => r.name !== "Goblin"),
      1,
    ),
  );
  bram.wait();
  assert.equal(bram.says(), "You’re up, Bram");
  assert.deepEqual(bram.buzzes, ["turn"]);
  bram.send(
    fight(
      PARTY.filter((r) => r.name !== "Bram"),
      2,
    ),
  );
  assert.equal(bram.says(), null);
});

test("a hidden combatant's turn makes nobody up and keeps who is next", () => {
  assert.ok(hiddenTurn(fight(PARTY, null)));
  assert.ok(!hiddenTurn(fight(PARTY, undefined)));
  const ayla = device("Ayla");
  const bram = device("Bram");
  // The public order: a hidden creature acts between Ayla and Bram.
  const order = [row("Ayla"), row("Bram")];
  for (const d of [ayla, bram]) d.join(fight(order, 1));
  const play = (turn, round) => {
    for (const d of [ayla, bram]) {
      d.send(fight(order, turn, { round }));
      d.wait();
    }
    return [ayla.says(), bram.says()];
  };
  assert.deepEqual(play(0, 2), ["You’re up, Ayla", "You’re next, Bram"]);
  assert.deepEqual(play(null, 2), [null, "You’re next, Bram"]);
  assert.deepEqual(bram.buzzes, ["next"], "the wait adds no buzz");
  assert.deepEqual(play(1, 2), ["You’re next, Ayla", "You’re up, Bram"]);
  assert.deepEqual(bram.buzzes, ["next", "turn"]);
  // One who drops meanwhile is not next any more.
  assert.deepEqual(play(0, 3), ["You’re up, Ayla", "You’re next, Bram"]);
  order[1] = { ...order[1], down: true };
  assert.deepEqual(play(null, 3), [null, null]);
  // Sitting down during it, there is nothing to say.
  const late = device("Ayla");
  late.join(fight([row("Ayla"), row("Bram")], null));
  assert.equal(late.says(), null);
});

test("the public order alone decides what a device shows", () => {
  // The same public frames, with and without a hidden row behind them, are
  // all the module is given: a hidden turn differs only by its `null`.
  const seen = (turns) => {
    const bram = device("Bram");
    bram.join(fight(PARTY, 0));
    return turns.map((turn) => {
      bram.send(fight(PARTY, turn));
      bram.wait();
      return [turn, bram.says(), bram.buzzes.length];
    });
  };
  const without = seen([1, 2, 3]);
  const withHidden = seen([1, null, 2, null, 3]).filter(([t]) => t !== null);
  assert.deepEqual(withHidden, without);
});

test("reconnecting, or being paired, sets the state with no buzz", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  bram.send(fight(PARTY, 1));
  bram.alerts.connected(false);
  assert.equal(bram.says(), null, "an old alert is worse than none");
  bram.wait();
  // A first frame without the list must not use up the quiet start.
  bram.alerts.receive({ roster: [] }, [], () => false);
  bram.send(fight(PARTY, 2), { reset: true });
  bram.wait();
  assert.equal(bram.says(), "You’re up, Bram");
  bram.send(fight(PARTY, 1), { reset: true });
  bram.wait();
  assert.deepEqual(bram.buzzes, []);
  bram.send(fight(PARTY, 2, { round: 2 }));
  bram.wait();
  assert.deepEqual(bram.buzzes, ["turn"], "later turns buzz as usual");
});

test("a pause hides the banner and is silent, during it and after", () => {
  const paused = { safety: { pause: { id: "p" } } };
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  bram.send(fight(PARTY, 1));
  bram.alerts.receive(paused, [], () => false);
  assert.equal(bram.says(), null);
  bram.wait();
  bram.send(fight(PARTY, 2));
  bram.wait();
  assert.equal(bram.says(), null);
  bram.alerts.receive({ safety: { pause: null } }, [], () => false);
  bram.wait();
  assert.equal(bram.says(), "You’re up, Bram");
  assert.deepEqual(bram.buzzes, []);
});

test("two characters: up before next, and both names when they tie", () => {
  const both = device("Bram", "Cato");
  both.join(fight(PARTY, 1));
  assert.equal(both.says(), "You’re next, Bram");
  both.send(fight(PARTY, 2));
  assert.equal(both.says(), "You’re up, Bram");
  both.send(fight(PARTY, 3));
  assert.equal(both.says(), "You’re up, Cato");
  const tied = PARTY.map((r) =>
    r.name === "Bram" || r.name === "Cato" ? { ...r, initiative: 4 } : r,
  );
  both.send(fight(tied, 2, { round: 2 }));
  assert.equal(both.says(), "You’re up, Bram and Cato");
});

test("two encounters: up first, then the one that moved last", () => {
  const bram = device("Bram");
  const other = (turn) => fight(PARTY, turn, { id: "e2" });
  bram.join([fight(PARTY, 0), other(0)]);
  bram.send([fight(PARTY, 1), other(0)]);
  bram.send([fight(PARTY, 1), other(1)]);
  assert.equal(bram.alerts.alert.encounter, "e2");
  bram.send([fight(PARTY, 0), other(1)]);
  bram.send([fight(PARTY, 1), other(1)]);
  assert.equal(bram.alerts.alert.encounter, "e1");
  bram.send([fight(PARTY, 1), other(2)]);
  assert.equal(bram.alerts.alert.kind, "up");
  assert.equal(bram.alerts.alert.encounter, "e2");
});

test("the cross hides it until the next change", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  bram.send(fight(PARTY, 1));
  bram.alerts.dismiss();
  bram.wait();
  bram.send(fight(PARTY, null));
  assert.equal(bram.says(), null);
  assert.deepEqual(bram.buzzes, []);
  bram.send(fight(PARTY, 2));
  assert.equal(bram.says(), "You’re up, Bram");
});

test("the device keeps its choices, and off means silent too", () => {
  const kept = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => kept.get(k) ?? null,
      setItem: (k, v) => kept.set(k, v),
    },
  });
  const bram = device("Bram");
  bram.alerts.setPrefs({ show: false });
  bram.join(fight(PARTY, 0));
  bram.send(fight(PARTY, 2));
  bram.wait();
  assert.equal(bram.says(), null);
  bram.alerts.setPrefs({ show: true, buzz: false });
  bram.wait();
  assert.equal(bram.says(), "You’re up, Bram");
  assert.deepEqual(bram.buzzes, []);
  const switched = [];
  const again = new TurnAlerts({ buzzing: (on) => switched.push(on) });
  assert.deepEqual(again.prefs, { show: true, buzz: false });
  again.setPrefs({ buzz: true });
  assert.deepEqual(switched, [false, true]);
});

test("leaving the table ends a waiting buzz", () => {
  const bram = device("Bram");
  bram.join(fight(PARTY, 0));
  bram.send(fight(PARTY, 2));
  bram.alerts.dispose();
  bram.wait();
  assert.equal(bram.says(), null);
  assert.deepEqual(bram.buzzes, []);
});
