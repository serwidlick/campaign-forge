import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ENDED,
  RETURN_SPREAD_MS,
  afterLostSeat,
  returnToTable,
} from "../src/lib/table-return.js";

const seat = { run: "r1", table: "t1" };

function attempt(overrides = {}) {
  const calls = [];
  const options = {
    seat,
    host: async () => ({ run: "r2", table: "t1" }),
    rejoin: async () => {
      calls.push("rejoin");
      return { session: { playerName: "Mira" } };
    },
    current: () => true,
    wait: async (ms) => calls.push(ms),
    random: () => 0.5,
    ...overrides,
  };
  return returnToTable(options).then((result) => ({ result, calls }));
}

test("a lost seat is a removal, a restart, another table or an older host", () => {
  assert.equal(afterLostSeat(seat, seat), "removed");
  assert.equal(afterLostSeat(seat, { run: "r2", table: "t1" }), "restarted");
  assert.equal(afterLostSeat(seat, { run: "r2", table: "t2" }), "other");
  for (const older of [null, {}, { run: "r2" }, { table: "t1" }]) {
    assert.equal(afterLostSeat(seat, older), "unknown");
    assert.equal(afterLostSeat(older, seat), "unknown");
  }
});

test("only a restart of the same table is rejoined, once, after a short spread", async () => {
  const back = await attempt();
  assert.deepEqual(back.calls, [RETURN_SPREAD_MS / 2, "rejoin"]);
  assert.deepEqual(back.result, {
    outcome: "seated",
    session: { playerName: "Mira" },
  });
  for (const now of [seat, { run: "r2", table: "t2" }, {}]) {
    const { result, calls } = await attempt({ host: async () => now });
    assert.equal(result.outcome, "leave");
    assert.deepEqual(calls, []);
  }
  const removed = await attempt({ host: async () => seat });
  assert.equal(removed.result.why, ENDED);
});

test("a refusal says why, and a host that goes away again is retried", async () => {
  const refused = await attempt({
    rejoin: async () => ({ refused: "the table is full" }),
  });
  assert.equal(refused.result.outcome, "leave");
  assert.match(refused.result.why, /the table is full$/);
  const gone = async () => {
    throw new Error("unreachable");
  };
  assert.deepEqual((await attempt({ host: gone })).result, {
    outcome: "retry",
  });
  assert.deepEqual((await attempt({ rejoin: gone })).result, {
    outcome: "retry",
  });
});

test("someone who leaves while it waits is not seated again", async () => {
  let here = true;
  const { result, calls } = await attempt({
    current: () => here,
    wait: async () => {
      here = false;
    },
  });
  assert.deepEqual(result, { outcome: "stale" });
  assert.deepEqual(calls, []);
});
