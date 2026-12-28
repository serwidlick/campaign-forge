import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { EncounterPanel } from "@/features/encounters/EncounterPanel";
import { flushOpenEditors, useCampaignStore } from "@/stores/campaign-store";

// A fight on a map, as the GM has it open. Two of the combatants stand on the
// map and one waits beside it.
let encounter = {
  id: "fight",
  type: "encounter",
  name: "At the bridge",
  tags: [],
  links: [],
  body: "",
  version: "original",
  shared: true,
  status: "running",
  turn: 0,
  round: 1,
  battle: { map: "map" },
  combatants: [
    { id: "mira", name: "Mira", initiative: 15, pos: [2, 1] },
    { id: "wolf", name: "Wolf", initiative: 9, pos: [6, 3] },
    { id: "tam", name: "Tam", initiative: 4 },
  ],
};
const map = {
  id: "map",
  type: "map",
  name: "Bridge",
  tags: [],
  links: [],
  body: "",
  version: "map",
  image: "assets/maps/bridge.png",
  width: 500,
  height: 300,
  grid: { size: 50, offsetX: 0, offsetY: 0, color: "#ffffff" },
};
window.save = ({ id, baseVersion, extra }) => {
  if (id !== encounter.id || baseVersion !== encounter.version)
    throw new Error("Stale encounter");
  encounter = {
    ...encounter,
    ...structuredClone(extra),
    version: crypto.randomUUID(),
  };
  return structuredClone(encounter);
};
window.read = async () => {
  if (!(await flushOpenEditors())) throw new Error("Could not save the fight");
  return structuredClone(encounter);
};
window.picture = async () => {
  const canvas = new OffscreenCanvas(500, 300);
  const context = canvas.getContext("2d");
  context.fillStyle = "#555555";
  context.fillRect(0, 0, 500, 300);
  return (await canvas.convertToBlob()).arrayBuffer();
};
useCampaignStore.setState({
  campaign: { id: "fixture" },
  elements: [encounter, map],
  selected: encounter,
  selectedId: encounter.id,
});

function Fixture() {
  return <EncounterPanel element={useCampaignStore((s) => s.selected)} />;
}
createRoot(document.getElementById("board")).render(<Fixture />);
