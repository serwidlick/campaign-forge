import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import App from "@/App";
import { table } from "@/lib/tauri";
import { useTableStore } from "@/stores/table-store";
import { fakeHost } from "../theories-host.mjs";

// The whole Android player app, seated at a table. Only the network is
// mocked: the test hands over the host's frames.
const waiting = [];
const queue = [];
table.nextEvent = () =>
  queue.length
    ? Promise.resolve(queue.shift())
    : new Promise((resolve) => waiting.push(resolve));
table.join = async (address, name) => ({
  address,
  playerName: name,
  playerId: "tam",
  gm: false,
  info: { name: "The Salt Road", version: 1, players: [] },
});
// A note of the player's own, kept as the host would.
let note = {
  id: "note",
  type: "note",
  name: "Bridge",
  author: "tam",
  tags: [],
  links: [],
  body: "",
  version: "1",
};
window.note = note;
table.fetchElement = async () => note;
table.updateNote = async (_, { name, body }) => {
  note = { ...note, name, body, version: note.version + "1" };
  window.frame({ delta: { reset: false, removed: [], upserts: [note] } });
  return note;
};
// The party's board of theories, once the test turns it on.
const theories = fakeHost();
table.theories = async (board, edit) =>
  structuredClone(theories.answer(board, edit));
window.theories = (cards) => {
  theories.change(() => ({ cards, threads: [] }));
  window.frame({
    plugins: [{ id: "theories", name: "Theories" }],
    theories: theories.frame(),
  });
};
table.discoverStop = async () => {};
table.reportPresence = async () => {};
window.frame = (extra) => {
  const frame = { version: 1, gm: false, spotlightSeq: 0, ...extra };
  if (waiting.length) waiting.shift()(frame);
  else queue.push(frame);
};
useTableStore.setState({ restore: async () => {} });
void useTableStore.getState().join("host", "Tam");
createRoot(document.getElementById("board")).render(<App />);
