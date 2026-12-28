import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

// The table store imports the game and presence custom elements.
globalThis.HTMLElement = class {};
const [{ table, useTableStore }, { ownerLabel }] = await loadModule([
  "/tests/table-leave-fixture.mjs",
  "/src/features/player/player-model.ts",
]);

const MIRA = "11111111-1111-4111-8111-111111111111";
const JO = "22222222-2222-4222-8222-222222222222";

/** Joins as an unpaired guest; `send` is the host's next live frame. */
async function joinAsGuest(t) {
  const frames = [];
  let wake;
  table.nextEvent = () =>
    new Promise((resolve) => {
      if (frames.length) resolve(frames.shift());
      else wake = resolve;
    });
  table.leave = async () => {};
  table.join = async () => ({
    address: "table.test",
    playerName: "Mira",
    playerId: null,
    recognized: false,
    gm: false,
    info: { name: "World", version: 0, players: [] },
  });
  assert.equal(await useTableStore.getState().join("table.test", "Mira"), true);
  t.after(() => useTableStore.getState().leave());
  return async (frame) => {
    const next = { version: 1, spotlightSeq: 0, gm: false, ...frame };
    if (wake) wake(next);
    else frames.push(next);
    wake = undefined;
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
}

const label = (owner) =>
  ownerLabel(owner, useTableStore.getState().session.info.players);

test("a device paired at the table can name its own character's player", async (t) => {
  const send = await joinAsGuest(t);
  await send({ playerId: MIRA, playerName: "Mira" });
  assert.equal(label(MIRA), "Mira");
});

test("someone else paired after we joined is named from the roster", async (t) => {
  const send = await joinAsGuest(t);
  assert.equal(label(JO), "another player");
  await send({
    playerId: null,
    roster: [
      { key: `player:${JO}`, name: "Jo", role: "player", state: "here" },
    ],
  });
  assert.equal(label(JO), "Jo");
});
