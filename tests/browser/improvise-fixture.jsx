import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { BibleScreen } from "@/features/bible/BibleScreen";
import { storage } from "@/lib/tauri";
import { flushOpenEditors, useCampaignStore } from "@/stores/campaign-store";

// The real GM workspace over a campaign held in memory. Only the storage
// boundary is replaced.
const files = new Map(window.initialPages.map((p) => [p.id, p]));
const log = [];
Object.assign(window, { files, log, failSave: false });
let made = 0;
const read = (id) => {
  if (!files.has(id)) throw Error("not found");
  return structuredClone(files.get(id));
};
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
  if (window.failSave) throw Error("offline");
  log.push("save");
  const page = files.get(input.id);
  if (input.baseVersion !== page.version) throw Error("conflict: changed");
  files.set(input.id, {
    ...input.extra,
    id: page.id,
    type: page.type,
    path: page.path,
    links: [...input.body.matchAll(/cf:\/\/element\/([\da-f-]+)/g)].map(
      (m) => m[1],
    ),
    name: input.name,
    tags: input.tags,
    body: input.body,
    version: page.version + "+",
  });
  return read(input.id);
};
storage.updateCampaign = async ({ extra }) => {
  log.push("settings");
  return { ...useCampaignStore.getState().campaign, ...extra };
};
window.state = () => useCampaignStore.getState();
window.flush = () => flushOpenEditors();
useCampaignStore.setState({
  campaign: { id: "fixture", path: "/fixture", name: "Harbour" },
  elements: [...files.keys()].map(read),
});
createRoot(document.getElementById("board")).render(<BibleScreen />);
