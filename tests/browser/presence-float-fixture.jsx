import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import App from "@/App";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

// The whole app window, on the GM's side: a campaign is open and its table
// is hosted, with nobody at it until the test seats them. Only the storage
// and the host are replaced.
const page = (id, type, name) => ({
  id,
  type,
  name,
  tags: [],
  links: [],
  path: `elements/${type}/${id}.md`,
  body: `# ${name}\n`,
  version: "v1",
});
const elements = [
  page("1", "npc", "Ondine"),
  page("2", "location", "Saltmere"),
  page("3", "quest", "The drowned bell"),
];
storage.listElements = async () => elements;
storage.listTrash = async () => [];
storage.searchElements = async () => [];
storage.readElement = async (id) => elements.find((e) => e.id === id);
useCampaignStore.setState({
  campaign: { id: "fixture", path: "/fixture", name: "Harbour" },
  elements,
  restore: async () => {},
  reloadCampaignMeta: async () => {},
});
window.seat = (roster) =>
  useTableStore.setState({ hosting: { code: "123456", players: [], roster } });
window.seat([]);
useTableStore.setState({ restore: async () => {} });
createRoot(document.getElementById("board")).render(<App />);
