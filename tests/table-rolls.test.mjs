import assert from "node:assert/strict";
import { test } from "node:test";

import { RollControl } from "../src/lib/rolls/control.js";
import { workings } from "../src/lib/table-rolls.js";

const roll = (over = {}) => ({
  request: "r1",
  target: "t1",
  initiative: true,
  label: "Initiative",
  name: "Ayla",
  dice: "d20",
  modifier: 3,
  sees: "player",
  answered: false,
  fixed: false,
  ...over,
});
const rolled = (total, over) => ({
  answered: true,
  fixed: true,
  result: { total, typed: false, rolls: [total - 3], modifier: 3 },
  ...over,
});
const typed = (total) =>
  rolled(total, { fixed: false, result: { total, typed: true } });
const frame = (mine = [], shared = []) => ({ rolls: { mine, shared } });

function seated(reply = () => true) {
  const sent = [];
  const buzzes = [];
  const control = new RollControl({
    send: (command) => {
      sent.push(command);
      return reply();
    },
    buzz: (kind) => buzzes.push(kind),
  });
  control.connected(true);
  control.receive({ epoch: 4, ...frame() });
  return { control, sent, buzzes };
}

test("a host that has sent no rolls frame is sent no answers", () => {
  const sent = [];
  const control = new RollControl({ send: (c) => sent.push(c) });
  control.connected(true);
  control.receive({ epoch: 1, roster: [] });
  assert.equal(control.ready, false);
  control.roll("t1");
  assert.deepEqual([control.items, sent], [[], []]);
});

test("rolling sends the modifier and mode once, and the result stays up", () => {
  const { control, sent, buzzes } = seated();
  control.receive(frame([roll()]));
  assert.deepEqual(buzzes, ["notice"]);
  assert.match(control.news, /initiative for Ayla/);
  control.step("t1", 1);
  control.setMode("t1", "advantage");
  control.roll("t1");
  control.roll("t1");
  assert.equal(sent.length, 1);
  const { submission, ...command } = sent[0];
  assert.match(submission, /^[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.deepEqual(command, {
    t: "rollAnswer",
    epoch: 4,
    request: "r1",
    target: "t1",
    reply: { how: "roll", modifier: 4, mode: "advantage" },
  });
  control.receive({ rollAcks: [{ submission }], ...frame([roll(rolled(17))]) });
  assert.equal(control.items[0].pending, null);
  assert.equal(control.news, "Ayla: 17.");
  control.finish("t1");
  control.receive(frame([roll(rolled(17))]));
  assert.deepEqual(control.items, []);
  assert.equal(buzzes.length, 1);
});

test("an answer cut off by the connection is sent again under the same id", () => {
  const { control, sent, buzzes } = seated();
  control.receive(frame([roll()]));
  control.roll("t1");
  control.connected(false);
  control.connected(true);
  control.receive({ epoch: 9, roster: [] });
  assert.equal(sent.length, 1, "not before the host has said it takes answers");
  control.receive({ epoch: 9, ...frame([roll()]) });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].submission, sent[0].submission);
  assert.equal(sent[1].epoch, 9);
  assert.equal(buzzes.length, 1, "an old request doesn't buzz again");
  control.receive({ rollAcks: [{ submission: sent[0].submission }] });
  control.connected(false);
  control.connected(true);
  control.receive(frame([roll()]));
  assert.equal(sent.length, 2);
});

test("a request closed while its answer was cut off is dropped", () => {
  const { control, sent } = seated();
  control.receive(frame([roll()]));
  control.roll("t1");
  control.connected(false);
  control.connected(true);
  control.receive(frame());
  assert.equal(sent.length, 1);
  assert.deepEqual(control.items, []);
});

test("a typed total can be corrected until the GM uses it", () => {
  const { control, sent } = seated();
  control.receive(frame([roll()]));
  control.type("t1");
  for (const bad of ["", "x", "1.5", "123456"]) {
    control.draft("t1", { total: bad });
    control.submit("t1");
    assert.match(control.items[0].error, /whole number/);
  }
  assert.deepEqual(sent, []);
  control.draft("t1", { total: " 71 " });
  control.submit("t1");
  assert.deepEqual(sent[0].reply, { how: "typed", total: 71, after: 0 });
  control.receive({
    rollAcks: [{ submission: sent[0].submission }],
    ...frame([roll(typed(71))]),
  });
  assert.equal(control.items[0].typing, false);
  control.finish("t1");
  assert.equal(control.correctable, true);
  control.unfold();
  control.type("t1");
  assert.equal(control.items[0].total, "71");
  control.draft("t1", { total: "−2" });
  control.submit("t1");
  assert.equal(sent[1].reply.total, -2);
  control.receive({
    rollAcks: [{ submission: sent[1].submission, error: "Already used." }],
  });
  assert.equal(control.items[0].error, "Already used.");
  assert.equal(control.items[0].typing, true);
  control.receive(frame([roll(rolled(71))]));
  assert.equal(control.items[0].typing, false, "used while correcting it");
  control.type("t1");
  assert.equal(control.items[0].typing, false);
});

test("a modifier that is not one is caught here", () => {
  const { control, sent } = seated();
  control.receive(frame([roll()]));
  control.draft("t1", { modifier: "2+" });
  control.roll("t1");
  assert.match(control.items[0].error, /-999 to 999/);
  assert.deepEqual(sent, []);
  control.draft("t1", { modifier: "" });
  control.roll("t1");
  assert.equal(sent[0].reply.modifier, 0);
});

test("a hidden roll offers no typing and tells no result", () => {
  const { control } = seated();
  control.receive(frame([roll({ sees: "hidden" })]));
  control.type("t1");
  assert.equal(control.items[0].typing, false);
  control.receive(
    frame([roll({ sees: "hidden", answered: true, fixed: true })]),
  );
  assert.equal(control.news, "Sent to the GM.");
});

test("Not now keeps the request waiting, and a new one opens the card", () => {
  const { control, buzzes } = seated();
  control.receive(frame([roll()]));
  control.draft("t1", { modifier: "7" });
  control.notNow();
  assert.deepEqual([control.folded, control.waiting], [true, 1]);
  control.receive(frame([roll()]));
  assert.equal(control.folded, true, "the same request leaves it folded");
  control.receive(frame([roll(), roll({ target: "t2", name: "Borin" })]));
  assert.equal(control.folded, false);
  assert.equal(control.items[0].modifier, "7");
  assert.equal(buzzes.length, 2);
});

test("requests that arrive in a pause wait for it to end", () => {
  const { control, buzzes } = seated();
  control.receive({ safety: { pause: { id: "p" } }, ...frame() });
  control.receive(
    frame(
      [roll(), roll({ target: "t2" })],
      [{ id: "s", label: "Luck", name: "Bo", total: 4 }],
    ),
  );
  assert.deepEqual([control.items, control.shared, buzzes], [[], [], []]);
  control.receive({ safety: { pause: null } });
  assert.equal(control.items.length, 2);
  assert.equal(control.shared.length, 1);
  assert.deepEqual(buzzes, ["notice"]);
});

test("others' results come up quietly, and old ones not at all", () => {
  const buzzes = [];
  const control = new RollControl({
    send: () => true,
    buzz: (k) => buzzes.push(k),
  });
  const shared = (id, total) => ({ id, label: "Luck", name: "Bo", total });
  control.receive(frame([], [shared("before", 1)]));
  assert.deepEqual(control.shared, []);
  control.receive(frame([], [shared("before", 1), shared("now", 12)]));
  assert.deepEqual(
    control.shared.map((r) => r.total),
    [12],
  );
  assert.equal(control.news, "Bo, Luck: 12.");
  control.putAwayShared();
  control.receive(frame([], [shared("before", 1), shared("now", 13)]));
  assert.deepEqual([control.shared, buzzes], [[], []]);
});

test("a total held up on this device gives way to a newer one", () => {
  const { control, sent } = seated();
  control.receive(frame([roll()]));
  control.type("t1");
  control.draft("t1", { total: "12" });
  control.connected(false);
  control.submit("t1");
  control.connected(true);
  const newer = roll({ ...typed(17), answers: 1 });
  control.receive(frame([newer]));
  // The host decides, and hears what this was typed after.
  const { submission, reply } = sent.at(-1);
  assert.equal(reply.after, 0);
  control.receive({ rollAcks: [{ submission, error: "Answered since." }] });
  const [item] = control.items;
  assert.equal(item.typing, false, "the newer answer shows");
  assert.equal(item.error, "Answered since.");
  control.type("t1");
  assert.equal(item.total, "17");
  control.draft("t1", { total: "18" });
  control.submit("t1");
  assert.deepEqual(sent.at(-1).reply, { how: "typed", total: 18, after: 1 });
});

test("news names nobody whom this device may no longer be told of", () => {
  const { control } = seated();
  const shared = (name) => ({ id: "s", label: "Luck", name, total: 9 });
  control.receive(frame([], [shared("Ayla")]));
  assert.match(control.news, /Ayla/);
  control.receive(frame([], [shared("Ana")]));
  assert.equal(control.news, "");
});

test("news says a corrected total, and only when it changed", () => {
  const { control } = seated();
  control.receive(frame([roll()]));
  control.receive(frame([roll(typed(17))]));
  assert.equal(control.news, "Ayla: 17.");
  control.receive(frame([roll(typed(18))]));
  assert.equal(control.news, "Ayla: 18.");
  const { told } = control;
  control.receive(frame([roll(typed(18))]));
  assert.equal(control.told, told, "the same total is not told twice");
  // Somebody else's, which everyone sees.
  const shared = (total) => ({ id: "s", label: "Luck", name: "Bo", total });
  control.receive(frame([], [shared(12)]));
  control.receive(frame([], [shared(13)]));
  assert.equal(control.news, "Bo, Luck: 13.");
  assert.equal(control.shared[0].total, 13);
  control.putAwayShared();
  const { told: before } = control;
  control.receive(frame([], [shared(14)]));
  assert.equal(control.told, before, "a result put away is told again");
});

test("news goes with its request, and the same words are told again", () => {
  const { control } = seated();
  control.receive(frame([roll()]));
  const { news, told } = control;
  // Asked again in one frame: a new card, in the same words.
  control.receive(frame([roll({ target: "t2" })]));
  assert.equal(control.news, news);
  assert.equal(control.told, told + 1);
  control.receive(frame([roll({ target: "t2", ...rolled(17) })]));
  assert.equal(control.news, "Ayla: 17.");
  // Closed, or the device is somebody else's now.
  control.receive({ epoch: 5, ...frame() });
  assert.equal(control.news, "");
});

test("a result says how it came about, when there is more to say", () => {
  const d20 = { total: 17, typed: false, rolls: [14], modifier: 3 };
  assert.equal(workings(d20), "14 + 3");
  assert.equal(workings({ ...d20, modifier: 0 }), "");
  assert.equal(workings({ ...d20, typed: true }), "");
  assert.equal(workings({ ...d20, rolls: [3, 5], modifier: -1 }), "3 + 5 − 1");
  assert.equal(
    workings({ ...d20, rolls: [14, 8], kept: 8, mode: "disadvantage" }),
    "14 and 8 with disadvantage, keeping 8, then + 3",
  );
});
