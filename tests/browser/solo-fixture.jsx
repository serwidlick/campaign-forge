import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { BibleScreen } from "@/features/bible/BibleScreen";
import { storage } from "@/lib/tauri";
import { flushOpenEditors, useCampaignStore } from "@/stores/campaign-store";

// The real GM workspace over a campaign held in memory, opened the way the
// app opens one. Only the storage boundary is replaced.
const files = new Map(window.initialPages.map((p) => [p.id, p]));
const log = [];
let meta = window.initialCampaign;
Object.assign(window, { files, log });
let made = 0;
const read = (id) => {
  if (!files.has(id)) throw Error("not found");
  return structuredClone(files.get(id));
};
storage.getCampaign = async () => meta;
storage.listElements = async () => [...files.keys()].map(read);
storage.listTrash = async () => [];
storage.searchElements = async () => [];
storage.readElement = async (id) => read(id);
storage.createElement = async (type, name, extra) => {
  log.push("create");
  const id = `${String(++made).padStart(8, "0")}-1111-4000-8000-000000000000`;
  files.set(id, {
    ...extra,
    id,
    type,
    name,
    tags: [],
    links: [],
    path: `elements/${type}/${id}.md`,
    body: `# ${name}\n`,
    version: "v1",
  });
  return read(id);
};
storage.saveElement = async (input) => {
  log.push("save " + input.id);
  const page = files.get(input.id);
  if (input.baseVersion && input.baseVersion !== page.version)
    throw Error("conflict: changed");
  files.set(input.id, {
    ...input.extra,
    id: page.id,
    type: page.type,
    path: page.path,
    links: [],
    name: input.name,
    tags: input.tags,
    body: input.body,
    version: page.version + "+",
  });
  return read(input.id);
};
storage.updateCampaign = async ({ extra }) => {
  log.push("settings");
  meta = { ...meta, ...extra };
  return meta;
};
window.state = () => useCampaignStore.getState();
window.flush = () => flushOpenEditors();
function App() {
  return useCampaignStore((s) => s.campaign) && <BibleScreen />;
}
createRoot(document.getElementById("board")).render(<App />);
window.openAgain = async (landing = null) => {
  window.state().closeCampaign();
  await new Promise((resolve) => setTimeout(resolve, 50));
  window.state().setLanding(landing);
  await window.state().restore();
};
await window.openAgain();
