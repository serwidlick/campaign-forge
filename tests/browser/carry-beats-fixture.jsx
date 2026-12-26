import React, { useState } from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ElementEditorFor } from "@/features/bible/ElementEditorFor";
import { PrepPanel } from "@/features/prep/PrepPanel";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

// The prep page beside both sessions, with the real editors and store. Only
// the campaign folder is mocked, with the host's version check.
const files = new Map();
let clock = 0;
const put = (page) => {
  files.set(page.id, { ...page, version: `v${++clock}` });
  return structuredClone(files.get(page.id));
};
const base = { type: "session", tags: [], links: [], updatedAt: "2026-12-24" };
put({
  ...base,
  id: "s12",
  name: "The docks",
  number: 12,
  status: "played",
  body: "They ran.",
  beats: [
    { id: "a", title: "Ivel offers a bribe", notes: "Fifty crowns." },
    { id: "b", title: "The ledger burns", role: "cliffhanger" },
  ],
});
put({
  ...base,
  id: "s13",
  name: "The ledger",
  number: 13,
  status: "planned",
  body: "Start at dawn.",
  beats: [{ id: "c", title: "Dawn", mood: "grey" }],
});
storage.readElement = async (id) => structuredClone(files.get(id));
storage.listElements = async () => [...files.values()].map((p) => ({ ...p }));
storage.listTrash = async () => [];
storage.saveElement = async ({ id, name, tags, body, extra, baseVersion }) => {
  await window.hold;
  const old = files.get(id);
  if (baseVersion !== old.version) throw `conflict: element ${id}`;
  return put({ ...base, id, name, tags, body, ...extra });
};
window.file = (id) => files.get(id);
window.state = () => {
  const { conflicts, saveStates, error } = useCampaignStore.getState();
  return { conflicts, saveStates, error };
};

function Column({ id }) {
  const element = useCampaignStore((s) => s.loaded[id]);
  const revision = useCampaignStore((s) => s.revisions[id] ?? 0);
  return (
    <div id={id} className="min-w-0 flex-1 overflow-y-auto">
      {element && (
        <ElementEditorFor key={`${id}:${revision}`} element={element} />
      )}
    </div>
  );
}

function Fixture() {
  const [choice, setChoice] = useState({ last: null, next: null });
  return (
    <div className="flex h-full bg-ink-950 text-ink-100">
      <div id="prep" className="min-w-0 flex-1">
        <PrepPanel choice={choice} onChoose={setChoice} onClose={() => {}} />
      </div>
      <Column id="s12" />
      <Column id="s13" />
    </div>
  );
}
const pages = await Promise.all(["s12", "s13"].map(storage.readElement));
useCampaignStore.setState({
  campaign: { id: "game", path: "/game", name: "Game" },
  elements: await storage.listElements(),
  paneIds: ["s12", "s13"],
  loaded: Object.fromEntries(pages.map((p) => [p.id, p])),
});
createRoot(document.getElementById("board")).render(<Fixture />);
