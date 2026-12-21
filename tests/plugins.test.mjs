import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const {
  AUDIENCES,
  audienceHint,
  onForGm,
  onForPlayers,
  openPlugin,
  radioTarget,
} = await loadModule("/src/features/plugins/plugin-model.ts");

test("the arrows step through a radio group and wrap at its ends", () => {
  assert.equal(radioTarget("ArrowRight", 0, 4), 1);
  assert.equal(radioTarget("ArrowDown", 3, 4), 0);
  assert.equal(radioTarget("ArrowLeft", 0, 4), 3);
  assert.equal(radioTarget("ArrowUp", 2, 4), 1);
  assert.equal(radioTarget("Home", 2, 4), 0);
  assert.equal(radioTarget("End", 1, 4), 3);
  // Any other key is left to the browser, and an empty group has no target.
  assert.equal(radioTarget("Tab", 1, 4), null);
  assert.equal(radioTarget(" ", 1, 4), null);
  assert.equal(radioTarget("ArrowRight", 0, 0), null);
});

test("the four audiences cover the GM and the players as Rust does", () => {
  assert.deepEqual(
    AUDIENCES.map((a) => [a.id, onForGm(a.id), onForPlayers(a.id)]),
    [
      ["off", false, false],
      ["everyone", true, true],
      ["gm", true, false],
      ["players", false, true],
    ],
  );
  for (const a of AUDIENCES) assert.equal(audienceHint(a.id), a.hint);
});

test("a player's open plugin closes when the GM switches it off", () => {
  const dice = { id: "dice-tray", name: "Dice tray" };
  const known = (id) => id === "dice-tray";
  assert.equal(openPlugin([dice], null, known), null);
  assert.deepEqual(openPlugin([dice], "dice-tray", known), dice);
  // Switched off for players, or for everybody: the frame no longer lists it.
  assert.equal(openPlugin([], "dice-tray", known), null);
  // A newer host's plugin this app has no surface for is never opened.
  const newer = { id: "from-a-newer-host", name: "Newer" };
  assert.equal(openPlugin([newer], "from-a-newer-host", known), null);
});
