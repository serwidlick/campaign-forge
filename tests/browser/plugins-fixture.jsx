import React, { useState } from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import {
  PlayerPluginButtons,
  PlayerPluginPanel,
} from "@/features/plugins/PlayerPlugins";
import { PluginsScreen } from "@/features/plugins/PluginsScreen";
import { onForPlayers, openPlugin } from "@/features/plugins/plugin-model";
import { surfaceOf } from "@/features/plugins/surfaces";
import { plugins } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

// The real plugin menu and player surfaces. Only the storage boundary is
// mocked: the audiences live in memory where campaign.json would hold them.
const CATALOGUE = [
  {
    id: "dice-tray",
    name: "Dice tray",
    description:
      "A tray of dice to roll on your own device. Rolls stay with whoever made them.",
  },
];
window.audiences = {};
window.writes = [];
const settings = () =>
  CATALOGUE.map((p) => ({ ...p, audience: window.audiences[p.id] ?? "off" }));
plugins.list = async () => settings();
plugins.setAudience = async (id, audience) => {
  if (window.failure) throw Error(window.failure);
  window.audiences[id] = audience;
  window.writes.push({ id, audience });
  window.dispatchEvent(new Event("audiences"));
  return settings();
};
useCampaignStore.setState({
  campaign: { id: "fixture", name: "Fixture", updatedAt: "v1" },
  reloadCampaignMeta: async () => {},
});

/** What the host would send a seated player, from the same audiences. */
function shared() {
  return settings()
    .filter((p) => onForPlayers(p.audience))
    .map(({ id, name }) => ({ id, name }));
}

function Player() {
  const [list, setList] = useState(shared);
  const [openId, setOpenId] = useState(null);
  React.useEffect(() => {
    const update = () => setList(shared());
    window.addEventListener("audiences", update);
    return () => window.removeEventListener("audiences", update);
  }, []);
  const open = openPlugin(list, openId, (id) => surfaceOf(id) !== null);
  return (
    <section
      aria-label="Player view"
      className="relative flex min-h-0 flex-1 flex-col border-l border-ink-800"
    >
      <div className="flex items-center gap-2 border-b border-ink-800 bg-ink-900 px-3 py-2 text-sm text-ink-300">
        <span className="flex-1">Seated at the table</span>
        <PlayerPluginButtons plugins={list} onOpen={setOpenId} />
      </div>
      <p className="p-4 text-sm text-ink-500">What the GM is sharing.</p>
      {open && (
        <PlayerPluginPanel plugin={open} onClose={() => setOpenId(null)} />
      )}
    </section>
  );
}

createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 bg-ink-950 text-ink-100">
    <section aria-label="GM view" className="min-h-0 flex-[3]">
      <PluginsScreen onClose={() => {}} />
    </section>
    <div className="flex min-h-0 flex-[2] flex-col">
      <Player />
    </div>
  </div>,
);
