import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ElementEditorFor } from "@/features/bible/ElementEditorFor";
import { storage } from "@/lib/tauri";
import { flushOpenEditors, useCampaignStore } from "@/stores/campaign-store";

// The real editor and save queue around a synthetic page. Only the storage
// boundary is replaced.
let page = window.initialPage;
const writes = [];
window.writes = writes;
let failure = null;
window.failSaves = (message) => (failure = message);
storage.saveElement = async (input) => {
  if (failure) throw Error(failure);
  writes.push(input);
  page = {
    ...page,
    ...input.extra,
    name: input.name,
    tags: input.tags,
    body: input.body,
    version: "v" + writes.length,
  };
  return structuredClone(page);
};
storage.listElements = async () => useCampaignStore.getState().elements;
storage.readElement = async (id) => {
  const found = window.otherPages.find((e) => e.id === id);
  if (!found) throw Error("not found");
  return structuredClone(found);
};
window.flush = () => flushOpenEditors();
window.changeKind = (type) =>
  useCampaignStore.setState((s) => ({ selected: { ...s.selected, type } }));
useCampaignStore.setState({
  campaign: { id: "fixture", path: "/fixture" },
  elements: [page, ...window.otherPages],
  selected: page,
  selectedId: page.id,
});

function Fixture() {
  const element = useCampaignStore((s) => s.selected);
  return <ElementEditorFor element={element} />;
}
createRoot(document.getElementById("board")).render(<Fixture />);
