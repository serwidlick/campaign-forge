import React, { useState } from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import {
  PlayerPluginButtons,
  PlayerPluginPanel,
} from "@/features/plugins/PlayerPlugins";
import { PluginsScreen } from "@/features/plugins/PluginsScreen";
import { onForPlayers, openPlugin } from "@/features/plugins/plugin-model";
import { hasPanel } from "@/features/plugins/surfaces";
import presenceCss from "@/lib/table-presence.css?inline";
import { mountTablePresence } from "@/lib/table-presence.js";
import { plugins } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { GM, MIRA, PEOPLE, chatOf } from "./plugins-chat-host.js";

// The real plugin menu and player surfaces. Only the storage boundary is
// mocked: the audiences live in memory where campaign.json would hold them.
const CATALOGUE = [
  {
    id: "dice-tray",
    name: "Dice tray",
    description:
      "A tray of dice to roll on your own device. Rolls stay with whoever made them.",
  },
  {
    id: "chat",
    name: "Chat",
    description:
      "Messages at the table: one conversation for everyone and private ones between two people, opened from the bubbles. Kept for the session only, never saved.",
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
  const open = openPlugin(list, openId, hasPanel);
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

/**
 * The presence bubbles, as the app mounts them once per window
 * (PresenceBar.tsx), with the app's chat controller attached. One window
 * is on screen at a time: this switches whose it is, the GM's or Mira's.
 * Both chats stay connected to the stand-in host meanwhile, as two real
 * windows would.
 */
function Seats() {
  const [seat, setSeat] = useState(GM);
  const bubbles = React.useRef(null);
  React.useEffect(() => {
    const stylesheet = URL.createObjectURL(
      new Blob([presenceCss], { type: "text/css" }),
    );
    bubbles.current = mountTablePresence({ stylesheet });
    return () => bubbles.current.remove();
  }, []);
  React.useEffect(() => {
    const node = bubbles.current;
    node.you = seat;
    node.roster = PEOPLE;
    const chat = chatOf(seat);
    chat.attach(node);
    return () => chat.detach();
  }, [seat]);
  return (
    <div
      role="group"
      aria-label="Whose window"
      className="flex gap-2 border-t border-ink-800 bg-ink-900 p-2 text-xs"
    >
      {[
        [GM, "The GM's window"],
        [MIRA, "Mira's window"],
      ].map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-pressed={seat === key}
          onClick={() => setSeat(key)}
          className={`rounded px-2 py-1 ${seat === key ? "bg-ember-500 text-ink-950" : "bg-ink-800 text-ink-200"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
// Both windows are at the table from the start.
chatOf(GM);
chatOf(MIRA);

createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 bg-ink-950 text-ink-100">
    <section aria-label="GM view" className="min-h-0 flex-[3]">
      <PluginsScreen onClose={() => {}} />
    </section>
    <div className="flex min-h-0 flex-[2] flex-col">
      <Player />
      <Seats />
    </div>
  </div>,
);
