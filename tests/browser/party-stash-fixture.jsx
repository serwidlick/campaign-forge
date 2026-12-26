import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { PlayerPluginPanel } from "@/features/plugins/PlayerPlugins";
import { PluginsScreen } from "@/features/plugins/PluginsScreen";
import { installTvNavigation } from "@/lib/tv-navigation";
import { StashSync } from "@/features/stash/StashSync";
import { plugins, stash, storage, table } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

// The GM's stash and a player's, over one file in memory. The rules live in
// Rust and are tested there; this host only does the sums the screens show.
const CAMPAIGN = "fixture";
const file = {
  campaignId: CAMPAIGN,
  readOnly: false,
  approval: false,
  units: ["pp", "gp", "ep", "sp", "cp"],
  entries: [],
  claims: [],
  notes: "",
  problems: [],
  copies: [],
};
window.file = file;
window.log = [];
window.asTv = installTvNavigation;
const holds = (c) => ["writing", "done", "returning"].includes(c.state);
const pages = [
  { id: "ring", type: "item", name: "Ring of Doom", tags: [], links: [] },
  {
    id: "ash",
    type: "character",
    role: "pc",
    name: "Ash",
    tags: [],
    links: [],
    shared: true,
    sheet: { owner: "mira" },
  },
  {
    id: "birch",
    type: "character",
    role: "pc",
    name: "Birch",
    tags: [],
    links: [],
    sheet: { owner: "tam" },
  },
];

function view() {
  return structuredClone({
    ...file,
    entries: file.entries.map((e) => {
      const taken = file.claims.filter((c) => c.entry === e.id && holds(c));
      const minus = (unit) =>
        taken.reduce((n, c) => n + (c.coins?.[unit] ?? 0), 0);
      return {
        ...e,
        remainingQty: e.coins
          ? null
          : e.qty - taken.reduce((n, c) => n + c.qty, 0),
        remainingCoins:
          e.coins &&
          Object.fromEntries(
            Object.entries(e.coins).map(([u, n]) => [u, n - minus(u)]),
          ),
        publicName: e.name ?? (e.coins ? "Coins" : "Unidentified item"),
        problem: null,
      };
    }),
  });
}
function publish() {
  const { entries, claims } = view();
  useTableStore.setState({
    stash: {
      open: true,
      approval: file.approval,
      entries: entries
        .filter((e) => e.state === "offered")
        .map((e) => {
          const of = claims.filter((c) => c.entry === e.id);
          return {
            id: e.id,
            name: e.publicName,
            qty: e.remainingQty ?? undefined,
            coins: e.remainingCoins ?? undefined,
            notes: e.notes,
            claimedBy: [...new Set(of.filter(holds).map((c) => c.byName))],
            mine: of.filter((c) => c.by === "mira" && !c.given),
          };
        }),
    },
  });
}
function done(result) {
  publish();
  window.changed?.({ elementIds: [], stashChanged: true });
  return result;
}
stash.read = async () => {
  if (window.unread) throw "The table can’t be reached.";
  return view();
};
stash.edit = async (_, change) => {
  window.log.push(change);
  if (window.failure) throw window.failure;
  if (change.kind === "add")
    file.entries.push({
      id: change.id,
      state: "prepared",
      item: null,
      name: null,
      qty: null,
      coins: null,
      weight: "",
      notes: "",
      gmNotes: "",
      ...change.fields,
    });
  else if (change.kind === "update")
    Object.assign(
      file.entries.find((e) => e.id === change.id),
      change.fields,
    );
  else if (change.kind === "remove")
    file.entries = file.entries.filter((e) => e.id !== change.id);
  else if (change.kind === "settings") Object.assign(file, change.fields);
  else file.notes = change.text;
  publish();
  return view();
};
const claim = (input, extra) =>
  file.claims.push({
    row: "0000000c",
    qty: null,
    coins: null,
    given: false,
    at: "",
    ...input,
    ...extra,
  });
stash.give = async ({ campaignId: _, ...input }) => {
  window.log.push(input);
  const owner = pages.find((p) => p.id === input.character).sheet.owner;
  // The host carries out a repeated ID once.
  if (!file.claims.some((c) => c.id === input.id))
    claim(input, { given: true, state: "done", by: owner, byName: owner });
  publish();
  const lost = window.lost;
  window.lost = false;
  if (lost) throw "The table can’t be reached.";
  return view();
};
stash.settle = async (_, id, action) => {
  window.log.push({ id, action });
  if (action === "undo" && window.failure) throw window.failure;
  file.claims.find((c) => c.id === id).state =
    action === "approve"
      ? "done"
      : action === "refuse"
        ? "refused"
        : "returned";
  publish();
  return view();
};
table.claimStash = async (input) => {
  window.log.push(input);
  await new Promise((resolve) => setTimeout(resolve, 150));
  const state = file.approval ? "asked" : "done";
  claim(input, { state, by: "mira", byName: "Mira" });
  return done({ state });
};
table.returnStash = async (id) => {
  file.claims.find((c) => c.id === id).state = "returned";
  return done({ state: "returned" });
};
storage.onFilesChanged = async (handler) => {
  window.changed = handler;
  return () => {};
};
plugins.list = async () => [
  {
    id: "party-stash",
    name: "Party stash",
    description: "Loot the party can share out.",
    audience: useCampaignStore.getState().campaign.plugins["party-stash"],
  },
];
plugins.setAudience = async (_, id, audience) => {
  useCampaignStore.setState((s) => ({
    campaign: { ...s.campaign, plugins: { [id]: audience } },
  }));
  return plugins.list();
};
useCampaignStore.setState({
  campaign: {
    id: CAMPAIGN,
    name: "Fixture",
    updatedAt: "v1",
    plugins: { "party-stash": "off" },
    players: [],
  },
  elements: pages,
  reloadCampaignMeta: async () => {},
});
const seat = () =>
  useTableStore.setState({
    session: {
      playerName: "Mira",
      playerId: "mira",
      gm: false,
      info: { name: "World", players: [] },
    },
    elements: [pages[1]],
    connection: "connected",
  });
seat();
publish();

createRoot(document.getElementById("board")).render(
  <div className="flex min-h-0 flex-1 max-md:flex-col">
    <StashSync />
    <section aria-label="GM view" className="min-h-0 min-w-0 flex-1">
      <PluginsScreen onClose={() => {}} />
    </section>
    <section
      aria-label="Player view"
      className="relative min-h-0 min-w-0 flex-1 border-l border-ink-800"
    >
      <PlayerPluginPanel
        plugin={{ id: "party-stash", name: "Party stash" }}
        onClose={() => (window.backedOut = true)}
      />
    </section>
  </div>,
);
