import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { EncounterPanel } from "@/features/encounters/EncounterPanel";
import { RollsSection } from "@/features/rolls/RollsSection";
import { TableScreen } from "@/features/table/TableScreen";
import { rolls, storage, table } from "@/lib/tauri";
import { installTvNavigation } from "@/lib/tv-navigation";
import { flushOpenEditors, useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

// The joined player's window, or with ?gm the hosting GM's encounter and
// Rolls section. Only the network and Rust are mocked.
const params = new URLSearchParams(location.search);
const waiting = [];
const queue = [];
window.sent = [];
window.frame = (extra) => {
  const frame = { version: 1, gm: false, spotlightSeq: 0, ...extra };
  if (waiting.length) waiting.shift().resolve(frame);
  else queue.push(frame);
};
window.drop = () => waiting.shift().reject(Error("offline"));
table.nextEvent = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
table.join = async (address, name) => ({
  address,
  playerName: name,
  playerId: null,
  gm: false,
  info: { name: "The Salt Road", version: 1, players: [] },
});
table.leave = async () => {};
table.fetchElement = async (id) =>
  structuredClone(useTableStore.getState().elements.find((e) => e.id === id));
table.updateNote = async (id, input) => ({
  ...useTableStore.getState().elements.find((e) => e.id === id),
  ...input,
  version: "2",
});
table.discoverStop = async () => {};
table.liveSend = async (command) => {
  window.sent.push(command);
  return true;
};
if (params.has("tv")) installTvNavigation();

let screen;
if (params.has("gm")) {
  let saved = {
    id: "gate",
    type: "encounter",
    name: "At the gate",
    tags: [],
    links: [],
    body: "",
    version: "v0",
    status: "planned",
    combatants: [
      { id: "ayla", element: "p-ayla", name: "Ayla" },
      { id: "borin", element: "p-borin", name: "Borin", initiative: 8 },
      { id: "cora", element: "p-cora", name: "Cora" },
      { id: "goblin", element: "p-gob", name: "Goblin", initiativeBonus: 2 },
      { id: "guard", name: "Guard" },
    ],
  };
  window.saves = 0;
  storage.saveElement = async ({ baseVersion, extra }) => {
    if (window.full) {
      window.failed = true;
      throw Error("disk full");
    }
    if (baseVersion !== saved.version) throw Error("Stale encounter");
    window.saves += 1;
    saved = {
      ...saved,
      ...structuredClone(extra),
      version: "v" + window.saves,
    };
    return structuredClone(saved);
  };
  window.saveEncounter = async () => {
    if (!(await flushOpenEditors())) throw Error("Could not save");
    return saved;
  };
  const page = (id, name, type, extra) => ({
    id,
    name,
    type,
    tags: [],
    links: [],
    ...extra,
  });
  useCampaignStore.setState({
    campaign: { id: "c", name: "The Salt Road" },
    elements: [
      saved,
      page("p-ayla", "Ayla", "character", { role: "pc" }),
      page("p-borin", "Borin", "character", { role: "pc" }),
      page("p-cora", "Cora", "character", { role: "pc" }),
      page("p-gob", "Goblin", "creature"),
    ],
    selected: saved,
    selectedId: saved.id,
  });
  const who = (character, name, person, personName, ready = true) => ({
    character,
    name,
    person,
    personName,
    ready,
  });
  rolls.people = async () =>
    [
      who("p-ayla", "Ayla", "player:ana", "Ana"),
      who("p-borin", "Borin", "player:bo", "Bo"),
      who("p-cora", "Cora", "player:cy", "Cy", false),
      who(null, "Dee", "guest:dee", "Dee"),
    ].filter((c) => c.name !== window.gone);
  rolls.act = async (action) => {
    window.sent.push(action);
    if (window.refuse) throw window.refuse;
  };
  window.host = (hostRolls) => useTableStore.setState({ hostRolls });
  const Encounter = () => {
    const element = useCampaignStore((s) => s.selected);
    return <EncounterPanel element={element} />;
  };
  screen = (
    <div className="h-full space-y-8 overflow-y-auto p-4">
      <Encounter />
      <RollsSection />
    </div>
  );
} else {
  void useTableStore.getState().join("host", "Tam");
  screen = <TableScreen />;
}

createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 flex-col bg-ink-950 text-ink-100">
    <div className="min-h-0 flex-1">{screen}</div>
  </div>,
);
