import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { TableScreen } from "@/features/table/TableScreen";
import { table } from "@/lib/tauri";
import { installTvNavigation } from "@/lib/tv-navigation";
import { useTableStore } from "@/stores/table-store";

// The joined player's window, its store and its marks. Only the network is
// mocked: the test hands over the host's frames and page bodies.
const waiting = [];
const queue = [];
let list = [];
table.nextEvent = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve, reject) => waiting.push({ resolve, reject }));
table.join = async (address, name) => ({
  address,
  playerName: name,
  playerId: "tam",
  gm: false,
  info: {
    name: "The Salt Road",
    version: 1,
    players: [],
    run: "one",
    table: "salt",
    searchV1: new URLSearchParams(location.search).has("search"),
  },
});
table.search = async (query) => window.searchHost(query);
table.leave = async () => {};
table.discoverStop = async () => {};
table.updateNote = async (id, input) => {
  if (window.away) throw Error("lost the GM");
  window.saved = input;
  return { ...list.find((e) => e.id === id), ...input, version: "2" };
};
table.fetchElement = async (id) => {
  if (window.away) throw Error("lost the GM");
  const element = list.find((e) => e.id === id);
  return element && { body: "What the party knows.", ...element };
};
// The host was restarted: it knows the table, and seats the player again
// once `window.held` lets it.
table.hostInfo = async () => ({ run: "two", table: "salt" });
table.rejoin = async () => {
  await window.held;
  const { session } = useTableStore.getState();
  return {
    session: {
      ...session,
      gm: window.madeGm ?? session.gm,
      info: { ...session.info, run: "two" },
    },
  };
};
window.lose = () => waiting.shift().reject("TABLE_UNAUTHORIZED");
window.share = (elements, reset = true) => {
  list = elements;
  const frame = {
    version: 1,
    gm: false,
    spotlightSeq: 0,
    delta: {
      reset,
      removed: [],
      upserts: elements,
      versions: Object.fromEntries(elements.map((e) => [e.id, e.version])),
      scheme: 1,
    },
  };
  if (waiting.length) waiting.shift().resolve(frame);
  else queue.push(frame);
};
window.offerGames = () => {
  const games = {
    rules: { enabled: true, games: [] },
    catalogue: [],
    rooms: [],
  };
  const frame = { version: 1, gm: false, spotlightSeq: 0, games };
  if (waiting.length) waiting.shift().resolve(frame);
  else queue.push(frame);
};
window.drop = () => waiting.shift().reject(Error("offline"));
if (new URLSearchParams(location.search).has("tv")) installTvNavigation();

void useTableStore.getState().join("host", "Tam");
createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 flex-col bg-ink-950 text-ink-100">
    <div className="min-h-0 flex-1">
      <TableScreen />
    </div>
  </div>,
);
