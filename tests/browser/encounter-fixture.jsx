import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { EncounterPanel } from "@/features/encounters/EncounterPanel";
import { storage } from "@/lib/tauri";
import { flushOpenEditors, useCampaignStore } from "@/stores/campaign-store";

// Exercise the GM save queue with a synthetic encounter. Only the storage
// boundary is mocked, including the round trip through a fresh page load.
let saved = window.initialEncounter ?? {
  id: "gate",
  type: "encounter",
  name: "At the gate",
  tags: [],
  links: [],
  body: "",
  version: "original",
  shared: false,
  status: "running",
  turn: 0,
  round: 3,
  combatants: [
    {
      id: "count",
      element: "private-character",
      name: "Count",
      showOnScreen: true,
      screenName: "Masked rider",
      hp: 17,
      notes: "Private",
    },
    {
      id: "guard",
      name: "Guard",
      element: "missing",
      screenName: "",
      initiative: 12,
    },
    { id: "scout", name: "Scout", hidden: true, audience: ["seat-1"] },
  ],
};
storage.saveElement = async ({ id, baseVersion, extra }) => {
  if (id !== saved.id || baseVersion !== saved.version)
    throw Error("Stale encounter");
  saved = { ...saved, ...structuredClone(extra), version: crypto.randomUUID() };
  return structuredClone(saved);
};
window.saveEncounter = async () => {
  if (!(await flushOpenEditors())) throw Error("Could not save the encounter");
  return saved;
};
useCampaignStore.setState({
  campaign: { id: "fixture" },
  elements: [
    saved,
    {
      id: "private-character",
      name: "Count",
      type: "character",
      portrait: "assets/images/count.png",
      tags: [],
      links: [],
      shared: false,
    },
  ],
  selected: saved,
  selectedId: saved.id,
});

function Fixture() {
  const element = useCampaignStore((s) => s.selected);
  return <EncounterPanel element={element} />;
}
createRoot(document.getElementById("board")).render(<Fixture />);
