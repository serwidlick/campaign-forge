import assert from "node:assert/strict";
import test from "node:test";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

const { CharacterSheet5e } = await loadModule(
  "/src/features/templates/CharacterSheet5e.tsx",
);

test("a read-only sheet follows a change to the open character's HP", () => {
  // Render twice in the same hook context so the second pass retains the
  // first sheet's local state, as when a newer version arrives from the GM.
  function Refresh() {
    const [hp, setHp] = useState(17);
    if (hp === 17) setHp(8);
    return CharacterSheet5e({
      element: {
        id: "pc",
        type: "character",
        sheet: { hp: { current: hp, max: 17 } },
        version: "v" + hp,
      },
      readOnly: true,
    });
  }
  const html = renderToStaticMarkup(createElement(Refresh));
  assert.match(
    html,
    /<input[^>]+aria-label="Current hit points"[^>]+value="8"/,
  );
});
