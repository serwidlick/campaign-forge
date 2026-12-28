/* global document, window */
import { createRoot } from "react-dom/client";

import { ImportMenu } from "../../src/features/import/ImportMenu";
import { VaultImportPanel } from "../../src/features/import/VaultImportPanel";
import { useCampaignStore } from "../../src/stores/campaign-store";
import "../../src/index.css";

const note = (key, more = {}) => ({
  key,
  folder: key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "",
  name: key.split("/").pop().replace(/\.md$/, ""),
  kind: "note",
  reason: null,
  tags: [],
  warnings: [],
  missing: [],
  ambiguous: [],
  files: [],
  state: "new",
  pageId: null,
  renamedFrom: null,
  shared: false,
  pageChanges: false,
  ...more,
});
const inn = {
  target: "Inn",
  matches: ["Places/North/Inn.md", "Places/South/Inn.md"],
  nearest: "Places/North/Inn.md",
  chosen: null,
};
const review = {
  name: "Saltmarsh vault",
  notes: [
    note("NPCs/Dara with a remarkably long name that has to be cut short.md", {
      kind: "character",
      reason: "folder NPCs",
      ambiguous: [inn],
      files: ["art/dara.png", "Harbour rules.pdf"],
    }),
    note("NPCs/Ivel.md", {
      kind: "character",
      reason: "folder NPCs",
      tags: ["npc/dock", "harbour"],
      ambiguous: [inn],
      warnings: ["Contains hidden comments."],
      missing: ["[[Nobody]]"],
    }),
    note("Rumours/The gate.md"),
    ...Array.from({ length: 4997 }, (_, n) =>
      note("Rumours/Rumour " + n + ".md"),
    ),
  ],
  skipped: [
    { key: "Board.canvas", reason: "This type of file stays in the vault." },
  ],
  missing: [],
};
const report = {
  id: "r",
  name: "Saltmarsh vault",
  importedAt: "2026-12-24T12:00:00Z",
  created: [],
  updated: [],
  skipped: [],
  unconverted: [
    {
      key: "NPCs/Ivel.md",
      text: "[[Nobody]]",
      reason: "Nothing has this name.",
    },
  ],
  unlisted: 0,
  missing: [],
};

window.sent = [];
let callback = 0;
window.__TAURI_INTERNALS__ = {
  transformCallback: () => ++callback,
  unregisterCallback() {},
  async invoke(command, args) {
    window.sent.push([command, args]);
    switch (command) {
      case "pick_vault":
        return { token: "t", name: review.name, notes: 5000, earlier: [] };
      case "review_vault":
        return review;
      case "preview_vault_note":
        return {
          original: "Ask at the [[Inn]].",
          converted: "Ask at the [Inn](cf://element/1).",
          cut: false,
        };
      case "import_vault":
        return report;
      case "import_history":
        return { imports: [], interrupted: [] };
      case "list_elements":
        return [];
      default:
        return null;
    }
  },
};
useCampaignStore.setState({
  campaign: { id: "game", path: "/game", name: "Game" },
  elements: [],
});
createRoot(document.getElementById("board")).render(
  <>
    <ImportMenu
      active={null}
      onOpen={(v) => (window.opened = v)}
      onClose={() => {}}
    />
    <VaultImportPanel onClose={() => {}} />
  </>,
);
