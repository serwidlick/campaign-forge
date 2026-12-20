import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

const { AUDIENCES, audienceHint, onForGm, onForPlayers, openPlugin } =
  await loadModule("/src/features/plugins/plugin-model.ts");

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
