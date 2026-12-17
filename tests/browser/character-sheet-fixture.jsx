import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { CharacterSheet5e } from "@/features/templates/CharacterSheet5e";
import { flushPlayerEditors } from "@/features/player/player-saves";
import { sheetPatch } from "@/lib/sheet-edits.js";
import initial from "../fixtures/phone-character.json";

window.writes = [];
window.flushSheet = flushPlayerEditors;
function Fixture() {
  const [element, setElement] = useState({
    id: "pc",
    type: "character",
    name: "Mira",
    version: "v1",
    sheet: initial,
  });
  return (
    <CharacterSheet5e
      element={element}
      onReadLatest={async () => ({
        ...element,
        version: "host",
        sheet: { ...element.sheet, hp: { ...element.sheet.hp, current: 11 } },
      })}
      onSave={async (sheet, baseVersion, base) => {
        if (window.failure) throw Error(window.failure);
        const saved = {
          ...element,
          sheet,
          version: "v" + (window.writes.length + 2),
        };
        window.writes.push({
          baseVersion,
          patch: sheetPatch(base, sheet),
          sheet,
        });
        setElement(saved);
        return saved;
      }}
    />
  );
}
createRoot(document.getElementById("board")).render(<Fixture />);
