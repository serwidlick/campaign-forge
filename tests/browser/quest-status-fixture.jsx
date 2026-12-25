import React, { useState } from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ElementEditorFor } from "@/features/bible/ElementEditorFor";
import { PrepPanel } from "@/features/prep/PrepPanel";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

// The prep page beside a quest, with the real editor and store. Only the
// campaign folder is mocked, with the host's version check.
const files = new Map();
let clock = 0;
const put = (page) => {
  files.set(page.id, { ...page, version: `v${++clock}` });
  return structuredClone(files.get(page.id));
};
const base = { tags: [], links: [], updatedAt: "2026-12-24", body: "" };
put({
  ...base,
  ...{ id: "s12", type: "session", name: "The docks", number: 12 },
  ...{ status: "played", links: ["ledger"] },
});
put({
  ...base,
  ...{ id: "ledger", type: "quest", name: "The missing ledger" },
  ...{ status: "played", body: "Ivel wants it back.", shared: true },
});
put({ ...base, id: "bell", type: "quest", name: "The silent bell" });
storage.readElement = async (id) => structuredClone(files.get(id));
storage.listElements = async () => [...files.values()].map((p) => ({ ...p }));
storage.listTrash = async () => [];
storage.saveElement = async ({ id, name, tags, body, extra, baseVersion }) => {
  await window.hold;
  const { type, version } = files.get(id);
  if (baseVersion !== version) throw `conflict: element ${id}`;
  return put({ ...base, id, type, name, tags, body, ...extra });
};
window.file = (id) => files.get(id);
window.state = () => {
  const { conflicts, error, revisions } = useCampaignStore.getState();
  return { conflicts, error, revisions };
};

function Fixture() {
  const [choice, setChoice] = useState({ last: null, next: null });
  const quest = useCampaignStore((s) => s.loaded.ledger);
  const revision = useCampaignStore((s) => s.revisions.ledger ?? 0);
  return (
    <div className="flex h-full bg-ink-950 text-ink-100">
      <div id="prep" className="min-w-0 flex-1">
        <PrepPanel choice={choice} onChoose={setChoice} onClose={() => {}} />
      </div>
      <div id="quest" className="min-w-0 flex-1 overflow-y-auto">
        {quest && <ElementEditorFor key={revision} element={quest} />}
      </div>
    </div>
  );
}
useCampaignStore.setState({
  campaign: { id: "game", path: "/game", name: "Game" },
  elements: await storage.listElements(),
  paneIds: ["ledger"],
  loaded: { ledger: await storage.readElement("ledger") },
});
createRoot(document.getElementById("board")).render(<Fixture />);
