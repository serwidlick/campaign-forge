import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";

import {
  holdReturns,
  tableStirred,
  watchIdle,
} from "../src/lib/presence/idle.js";
import { PauseControl } from "../src/lib/safety/pause.js";
import { RoundControl, randomId } from "../src/lib/safety/round.js";
import { confirmText } from "../src/lib/safety/wording.js";
import { TableSafety } from "../src/lib/table-safety.js";

beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"] }));
afterEach(() => {
  holdReturns(false);
  mock.timers.reset();
});

const settled = () => new Promise((resolve) => setImmediate(resolve));

function safety(over = {}) {
  return {
    pauseEnabled: true,
    pause: null,
    canPause: 3,
    listed: true,
    lines: [],
    veils: [],
    ...over,
  };
}

/** A seated, connected control that records what it sends. */
function seated(reply = () => true) {
  const sent = [];
  const control = new PauseControl({
    send: (command) => {
      sent.push(command);
      return reply();
    },
  });
  control.connected(true);
  control.receive({ epoch: 4, safety: safety() });
  return { control, sent };
}

test("nothing is offered or sent to a host that has shown no safety frame", () => {
  const sent = [];
  const control = new PauseControl({ send: (c) => sent.push(c) });
  control.connected(true);
  control.receive({ epoch: 1, roster: [] });
  control.press();
  control.confirm();
  assert.equal(control.panel, null);
  assert.deepEqual(sent, []);
});

test("a pause takes two taps and is sent once", () => {
  const { control, sent } = seated();
  control.press();
  assert.equal(control.panel, "confirm");
  assert.deepEqual(sent, [], "the first tap sends nothing");
  control.confirm();
  control.confirm();
  control.press();
  assert.deepEqual(sent, [{ t: "safetyPause", epoch: 4 }]);
  assert.equal(control.panel, null, "the presser's dialog is gone");
});

test("the presser's screen is the one everybody has", () => {
  const presser = seated().control;
  const other = seated().control;
  presser.press();
  presser.confirm();
  const frame = { safety: safety({ pause: { id: "p1" } }) };
  presser.receive(frame);
  other.receive(frame);
  const shown = ({ panel, resumed, paused }) => ({ panel, resumed, paused });
  assert.deepEqual(shown(presser), shown(other));
  assert.equal(presser.panel, "paused");
  mock.timers.tick(60_000);
  assert.equal(presser.panel, "paused", "no fallback after it went through");

  // Folded, it stays paused until the GM resumes; the next pause opens again.
  presser.dismiss();
  presser.receive({ safety: safety({ pause: { id: "p1" }, canPause: 2 }) });
  assert.equal(presser.panel, null);
  presser.receive({ safety: safety() });
  assert.ok(presser.resumed && !presser.paused);
  presser.receive({ safety: safety({ pause: { id: "p2" } }) });
  assert.equal(presser.panel, "paused");
  assert.equal(presser.resumed, false);
});

test("a press that never shows says so after three seconds, unsent again", () => {
  const { control, sent } = seated();
  control.press();
  control.confirm();
  mock.timers.tick(2999);
  assert.equal(control.panel, null);
  // The socket drops and comes back with no pause: still nothing is resent.
  control.connected(false);
  control.connected(true);
  control.receive({ epoch: 4, safety: safety() });
  mock.timers.tick(1);
  assert.equal(control.panel, "unsure");
  mock.timers.tick(120_000);
  control.connected(false);
  control.connected(true);
  control.receive({ epoch: 5, safety: safety() });
  assert.equal(sent.length, 1);
});

test("without a connection the button says to speak up, and sends nothing", async () => {
  const { control, sent } = seated();
  control.connected(false);
  control.press();
  assert.equal(control.panel, "offline");
  assert.deepEqual(sent, []);

  // It drops with the dialog open.
  control.dismiss();
  control.connected(true);
  control.press();
  control.connected(false);
  assert.equal(control.panel, "offline");

  // The socket refuses it outright; the app only says it failed.
  const closed = seated(() => false);
  closed.control.press();
  closed.control.confirm();
  assert.equal(closed.control.panel, "offline");
  const failed = seated(() => Promise.resolve(false));
  failed.control.press();
  failed.control.confirm();
  await settled();
  assert.equal(failed.control.panel, "unsure");
});

test("the GM's switch closes an open confirmation and leaves a pause up", () => {
  const { control, sent } = seated();
  control.press();
  control.receive({ safety: safety({ pauseEnabled: false }) });
  assert.equal(control.panel, "off");
  control.confirm();
  assert.deepEqual(sent, []);
  control.receive({
    safety: safety({ pauseEnabled: false, pause: { id: "p" } }),
  });
  assert.equal(control.panel, "paused");
});

test("the wording fits how many people could press", () => {
  assert.match(confirmText(5)[1], /won’t show or save who pressed it\. People/);
  assert.match(confirmText(3)[1], /People may still guess/);
  assert.match(confirmText(2)[1], /only two players can press it/);
  assert.match(confirmText(1)[1], /the GM will know it was you/);
  assert.match(confirmText(0)[1], /the GM will know it was you/);
  assert.equal(confirmText(3).length, 2);
  assert.match(confirmText(3, true)[2], /shared screen/);
  for (const people of [0, 1, 2, 3])
    assert.doesNotMatch(confirmText(people, true).join(" "), /anonymous/i);
});

// ---- Coming back from idle ---------------------------------------------------

const MINUTES = 60_000;

/** Ticks in small steps: a mocked clock reads the end of its tick. */
function pass(ms) {
  for (let left = ms; left > 0; left -= 100) mock.timers.tick(100);
}

/** A device whose reports are kept, with the time of each. */
function device(delay) {
  const target = new EventTarget();
  const reports = [];
  const stop = watchIdle({
    target,
    returnDelay: delay && (() => delay),
    onChange: (away) => reports.push([away, Date.now()]),
  });
  return {
    reports,
    stop,
    touch: () => target.dispatchEvent(new Event("pointerdown")),
  };
}

test("a return from idle is reported 10 to 20 seconds late", () => {
  const phone = device();
  mock.timers.tick(5 * MINUTES);
  assert.deepEqual(phone.reports, [[true, 5 * MINUTES]]);
  phone.touch();
  mock.timers.tick(9_999);
  phone.touch();
  assert.equal(phone.reports.length, 1);
  mock.timers.tick(10_001);
  assert.equal(phone.reports.length, 2);
  assert.equal(phone.reports[1][0], false);
  phone.stop();
});

test("a sleeping phone picked up to pause comes back with the others", () => {
  const presser = device(10_000);
  const other = device(20_000);
  mock.timers.tick(5 * MINUTES);
  const { control } = seated();
  presser.touch();
  control.press();
  // Thinking it over for longer than the delay tells nobody anything.
  mock.timers.tick(30_000);
  assert.equal(presser.reports.length, 1);
  control.confirm();
  mock.timers.tick(200);
  const pausedAt = Date.now();
  control.receive({ safety: safety({ pause: { id: "p" } }) });
  pass(20_000);
  // Both are drawn back by the pause, no sooner than ten seconds after it,
  // though only one of them was ever touched.
  assert.deepEqual(presser.reports[1], [false, pausedAt + 10_000]);
  assert.deepEqual(other.reports[1], [false, pausedAt + 20_000]);
  // And they go away again together.
  pass(5 * MINUTES);
  assert.equal(presser.reports.length, 3);
  assert.deepEqual(presser.reports[2], other.reports[2]);
  presser.stop();
  other.stop();
});

test("a pause restarts everyone's idle clock at once", () => {
  const early = device();
  mock.timers.tick(4 * MINUTES);
  const late = device();
  tableStirred();
  mock.timers.tick(5 * MINUTES);
  assert.deepEqual(early.reports, [[true, 9 * MINUTES]]);
  assert.deepEqual(late.reports, early.reports);
  early.stop();
  late.stop();
});

test("a cancelled confirmation lets the return go, with a fresh wait", () => {
  const phone = device(10_000);
  mock.timers.tick(5 * MINUTES);
  const { control } = seated();
  phone.touch();
  control.press();
  mock.timers.tick(15_000);
  control.dismiss();
  const cancelled = Date.now();
  mock.timers.tick(10_000);
  assert.deepEqual(phone.reports[1], [false, cancelled + 10_000]);
  phone.stop();
});

// ---- Ask the table -----------------------------------------------------------

test("an answer is resent after a reconnect under the same id", () => {
  const sent = [];
  const round = new RoundControl({ send: (c) => (sent.push(c), true) });
  round.receive({ epoch: 2, safetyRound: { open: "r1" } });
  assert.ok(round.shown);
  round.draft[0] = "  Gore ";
  round.draft[3] = "Spiders";
  round.submit();
  round.submit();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].entries, ["Gore", "Spiders"]);
  assert.match(
    sent[0].submission,
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  );
  // The next socket's first frame.
  round.receive({ epoch: 3, safetyRound: { open: "r1" } });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], { ...sent[0], epoch: 3 });
  round.receive({ safetyAcks: [{ submission: "someone else" }] });
  assert.equal(round.phase, "sending");
  round.receive({ safetyAcks: [{ submission: sent[0].submission }] });
  assert.equal(round.phase, "sent");
  round.receive({ epoch: 4, safetyRound: { open: "r1" } });
  assert.equal(sent.length, 2, "an answer that arrived is not sent again");
});

test("a refused or late answer says why, and an empty one can be sent", () => {
  const sent = [];
  const round = new RoundControl({ send: (c) => (sent.push(c), true) });
  round.receive({ safetyRound: { open: "r1" } });
  round.submit();
  assert.deepEqual(sent[0].entries, []);
  round.receive({
    safetyAcks: [{ submission: sent[0].submission, error: "Too long." }],
  });
  assert.equal(round.phase, "writing");
  assert.equal(round.error, "Too long.");
  round.submit();
  round.receive({ safetyRound: { open: null } });
  assert.match(round.error, /closed this round before/);
  round.receive({ safetyRound: { open: "r2" } });
  round.submit();
  assert.notEqual(sent.at(-1).submission, sent[0].submission);
});

test("a pause leaves the draft of an answer alone", () => {
  const tools = new TableSafety({ send: () => true });
  tools.connected(true);
  tools.receive({ safety: safety(), safetyRound: { open: "r1" } });
  tools.round.draft[0] = "Half a thou";
  tools.receive({ safety: safety({ pause: { id: "p" } }) });
  assert.equal(tools.pause.panel, "paused");
  tools.pause.dismiss();
  assert.ok(tools.round.shown);
  assert.equal(tools.round.draft[0], "Half a thou");
  tools.dispose();
});

test("ids are random version 4 UUIDs", () => {
  const ids = new Set(Array.from({ length: 50 }, randomId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^.{14}4.{4}[89ab]/);
});
