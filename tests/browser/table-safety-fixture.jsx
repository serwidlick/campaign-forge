import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { PauseNotice } from "@/features/safety/PauseNotice";
import { SafetyPanel } from "@/features/safety/SafetyPanel";
import { TableScreen } from "@/features/table/TableScreen";
import { safety, table } from "@/lib/tauri";
import { installTvNavigation } from "@/lib/tv-navigation";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

// The joined player's window, or with ?gm the hosting GM's. Only the
// network and Rust are mocked: the test hands over the host's frames.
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
table.discoverStop = async () => {};
table.liveSend = async (command) => {
  window.sent.push(command);
  return true;
};
// The host's copy of the shared pages, and the saves it took or refused.
window.pages = [];
window.saves = [];
window.refuse = false;
const page = (id) => window.pages.find((e) => e.id === id);
const saved = (id, input) => {
  if (window.refuse) throw Error("The table did not answer.");
  window.saves.push({ id, input });
  page(id).version += "+";
};
table.fetchElement = async (id) => structuredClone(page(id) ?? null);
table.fetchAsset = async (path) =>
  Uint8Array.from(atob(window.assets[path]), (c) => c.charCodeAt(0)).buffer;
table.updateNote = async (id, input) => {
  saved(id, input);
  return structuredClone(Object.assign(page(id), input));
};
table.updateSheet = async (id, patch) => {
  saved(id, patch);
  return structuredClone(page(id));
};
if (params.has("tv")) installTvNavigation();

let screen;
if (params.has("gm")) {
  const settings = {
    pause: true,
    lines: [{ id: "l1", text: "Harm to children" }],
    veils: [],
    unreadable: 1,
    broken: false,
  };
  safety.settings = async () => structuredClone(settings);
  safety.edit = async (campaignId, edit) => {
    window.sent.push(edit);
    if (edit.do === "add") {
      if (edit.text === "refused") throw "That list is full.";
      settings[edit.list].push({ id: edit.text, text: edit.text });
    }
    if (edit.do === "pause") settings.pause = edit.on;
    if (edit.do === "move") {
      settings.veils.push(...settings.lines.splice(0, 1));
    }
    return structuredClone(settings);
  };
  safety.round = async (action) => void window.sent.push(action);
  safety.pause = async () => void window.sent.push("pause");
  safety.resume = async (id) => void window.sent.push(["resume", id]);
  table.screen = async (input) => {
    window.sent.push(["screen", input.action, input]);
    const screen = {
      target: 1,
      phase: "connected",
      display: "showing",
      revision: 3,
      playback: window.playing,
    };
    return {
      ...screen,
      epoch: "e1",
      groupRevision: 3,
      screens: [screen],
    };
  };
  useCampaignStore.setState({
    campaign: { id: "c", name: "The Salt Road" },
    reloadCampaignMeta: async () => {},
  });
  const player = { token: "bo", name: "Bo", online: true, playerId: null };
  useTableStore.setState({
    hosting: { code: "123456", players: [player], roster: [] },
  });
  window.host = (hostSafety) => useTableStore.setState({ hostSafety });
  window.host({ pause: null, canPause: 3, round: null, review: [] });
  screen = (
    <>
      <SafetyPanel onClose={() => {}} />
      <PauseNotice />
    </>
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
