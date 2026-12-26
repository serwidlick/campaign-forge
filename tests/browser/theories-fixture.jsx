import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { TableScreen } from "@/features/table/TableScreen";
import { BibleScreen } from "@/features/bible/BibleScreen";
import { GmTheories } from "@/features/theories/GmTheories";
import { table } from "@/lib/tauri";
import { installTvNavigation } from "@/lib/tv-navigation";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";
import { fakeHost } from "../theories-host.mjs";

// The joined player's window with its store, or the GM's view of the board.
// Only the network is mocked, by a stand-in for the host's board.
const query = new URLSearchParams(location.search);
const page = (id, name, type, extra = {}) => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  version: "1",
  ...extra,
});
const PAGES = [
  page("ash", "Ash Rowan", "character", { role: "npc" }),
  page("guild", "Salt Guild", "faction"),
  page("coast", "The Coast", "location"),
];

if (query.has("gm")) {
  window.opened = [];
  window.audience = (word) =>
    useCampaignStore.setState((s) => ({
      campaign: { ...s.campaign, plugins: { theories: word } },
    }));
  useCampaignStore.setState({
    campaign: {
      id: "c",
      path: "folder",
      name: "The Salt Road",
      plugins: { theories: "everyone" },
      players: [
        { id: "mira", name: "Mira" },
        { id: "tam", name: "Tam" },
      ],
    },
    elements: [
      { ...PAGES[0], shared: true, audience: ["mira"] },
      { ...PAGES[1], shared: true },
      page("board", "What is going on?", "theory", {
        theory: {
          version: 1,
          for: "party",
          cards: [
            { id: "a", element: "ash", x: 4800, y: 5000, by: "mira" },
            { id: "b", element: "guild", x: 5200, y: 5000, by: "tam" },
            { id: "c", text: "Smugglers?", x: 5000, y: 5300, by: "tam" },
          ],
          threads: [{ id: "t", from: "a", to: "b", label: "pays", by: "mira" }],
        },
      }),
    ],
  });
} else {
  const host = fakeHost();
  window.host = host;
  const waiting = [];
  const queue = [];
  const send = (frame) =>
    waiting.length ? waiting.shift().resolve(frame) : queue.push(frame);
  table.nextEvent = () =>
    queue.length
      ? Promise.resolve(queue.shift())
      : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  table.join = async (address, name) => ({
    address,
    playerName: name,
    playerId: "tam",
    gm: false,
    info: { name: "The Salt Road", version: 0, players: [] },
  });
  table.leave = async () => {};
  table.discoverStop = async () => {};
  table.fetchElement = async (id) => ({
    body: "What the party knows.",
    ...PAGES.find((e) => e.id === id),
  });
  table.theories = async (board, edit) => {
    if (window.offline) throw Error("offline");
    return structuredClone(host.answer(board, edit));
  };
  const frame = (extra) => ({
    version: 1,
    gm: false,
    spotlightSeq: 0,
    ...extra,
  });
  const ON = [{ id: "theories", name: "Theories" }];
  window.live = () => send(frame({ theories: host.frame() }));
  window.connect = () =>
    send(
      frame({
        delta: { reset: true, removed: [], upserts: PAGES },
        plugins: ON,
        theories: host.frame(),
      }),
    );
  window.drop = () => waiting.shift().reject(Error("offline"));
  window.off = () => send(frame({ plugins: [] }));
  if (query.has("tv")) installTvNavigation();
  void useTableStore.getState().join("host", "Tam");
  window.connect();
}

createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 flex-col bg-ink-950 text-ink-100">
    <div className="min-h-0 flex-1">
      {query.get("gm") === "app" ? (
        <BibleScreen />
      ) : query.has("gm") ? (
        <GmTheories onOpen={(id) => window.opened.push(id)} />
      ) : (
        <TableScreen />
      )}
    </div>
  </div>,
);
window.ready = true;
