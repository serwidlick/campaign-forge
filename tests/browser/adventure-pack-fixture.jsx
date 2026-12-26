/* global document, TextEncoder, window */
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { ImportMenu } from "../../src/features/import/ImportMenu";
import { PackExportPanel } from "../../src/features/packs/PackExportPanel";
import { PackImportPanel } from "../../src/features/packs/PackImportPanel";
import { useCampaignStore } from "../../src/stores/campaign-store";
import "../../src/index.css";

const row = (id, name, kind, group, why, included, more = {}) => ({
  id,
  name,
  kind,
  group,
  why,
  included,
  playerCharacter: false,
  ...more,
});
const rows = ({ include, exclude }) =>
  [
    row("arc", "Smugglers of the salt quay", "arc", "needed", "Chosen", true),
    row("inn", "The Eel Inn", "location", "needed", "Linked from arc", true),
    row(
      "hero",
      "Priya's ranger",
      "character",
      "linked",
      "Linked from arc",
      false,
      { playerCharacter: true },
    ),
    row("dusk", "Quay at dusk", "scene", "linked", "Scene for Night 1", false),
    row(
      "waves",
      "Waves",
      "recording",
      "linked",
      "Played in Quay at dusk",
      false,
    ),
    row(
      "diary",
      "Diary",
      "journal",
      "left",
      "Journals stay in the campaign.",
      false,
    ),
  ].map((r) => ({
    ...r,
    included: (r.included || include.includes(r.id)) && !exclude.includes(r.id),
  }));
const page = (id, name, kind, more = {}) => ({
  id,
  name,
  kind,
  playerCharacter: false,
  unsupported: false,
  path: `elements/${kind}/${id}.md`,
  notes: [],
  ...more,
});
const view = {
  token: "t",
  packId: "p",
  release: 1,
  title: "The salt quay",
  author: "",
  terms: "CC BY 4.0",
  description: "A short adventure in a harbour town.",
  contentNotes: ["spiders"],
  rules: "dnd5e",
  createdAt: "2026-12-24T12:00:00Z",
  root: "arc",
  bytes: 123456,
  pages: [
    page("arc", "Smugglers of the salt quay", "arc"),
    page("inn", "The Eel Inn", "location", {
      notes: ["Holds HTML, which is shown as plain text and never run."],
    }),
    page("dusk", "Quay at dusk", "scene"),
  ],
  files: [
    {
      path: "assets/maps/the-quay-with-quite-a-long-file-name-for-a-map.png",
      name: null,
      bytes: 9000,
      size: [2048, 1024],
    },
    {
      path: "assets/screen/3b5c1a52-0000-4000-8000-000000000001.m4a",
      name: "Waves",
      bytes: 1505,
      size: null,
    },
  ],
};

window.sent = [];
let callback = 0;
window.__TAURI_INTERNALS__ = {
  transformCallback: () => ++callback,
  unregisterCallback() {},
  async invoke(command, args) {
    window.sent.push([command, args]);
    switch (command) {
      case "pack_contents":
        return rows(args.selection);
      case "past_packs":
        return [];
      case "scene_command":
        return { scenes: [{ id: "dusk", name: "Quay at dusk" }] };
      case "review_pack":
        return {
          ...view,
          ...args.details,
          changes: {
            "elements/location/inn.md": [
              "“the ledger” leads to a page that stays behind.",
            ],
          },
          names: ["elements/location/inn.md"],
          fileName: "the-salt-quay.adventure.zip",
        };
      case "pack_file":
        return new TextEncoder().encode("---\nname: The Eel Inn\n---\nWarm.")
          .buffer;
      case "save_pack":
        return "the-salt-quay.adventure.zip";
      case "pick_pack":
        return { ...view, earlier: null, states: {}, gone: [] };
      case "preview_pack_page":
        return "Warm. <script>alert(1)</script>";
      case "import_pack":
        return {
          id: "r",
          name: view.title,
          importedAt: view.createdAt,
          created: ["new"],
          updated: [],
          skipped: [],
          unconverted: [],
          unlisted: 0,
          missing: [],
          root: null,
          scenes: 1,
        };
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
  campaign: { id: "game", path: "/game", name: "Game", rules: "dnd5e" },
  elements: [],
});
function Board() {
  const [view, setView] = useState(null);
  return (
    <>
      <ImportMenu active={null} onOpen={setView} onClose={() => {}} />
      {view === "export" && <PackExportPanel onClose={() => setView(null)} />}
      {view === "pack" && <PackImportPanel onClose={() => setView(null)} />}
    </>
  );
}
createRoot(document.getElementById("board")).render(<Board />);
