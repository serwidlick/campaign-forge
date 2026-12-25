import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ElementEditorFor } from "@/features/bible/ElementEditorFor";
import { SecretsView } from "@/features/secrets/SecretsView";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

// The GM's side of secrets with the real panels, dialogs and store. Only the
// host is mocked: it keeps the record, and can lose an answer it has acted on.
const page = (id, type, name, extra = {}) => ({
  id,
  type,
  name,
  tags: [],
  links: [],
  path: `elements/${type}/${id}.md`,
  body: "Private words.",
  version: "1",
  updatedAt: "1",
  ...extra,
});
const files = new Map(
  [
    page("ivel", "character", "Harbourmaster Ivel", { role: "npc" }),
    page("ledger", "item", "The tide ledger"),
    page("s6", "session", "The Lamp Room", { number: 6, status: "played" }),
    page("s7", "session", "The Tide Turns", { number: 7, beats: [] }),
    page("fight", "encounter", "At the harbour", {
      status: "planned",
      combatants: [{ id: "c1", name: "Ivel", element: "ivel" }],
    }),
    page("forged", "secret", "Ivel forged the ledger", {
      body: "He was paid.\n\n## Players know\n\nThe ink is newer.\n",
      secret: {
        version: 1,
        title: "The ledger is a forgery",
        sources: [{ id: "w1", element: "ivel", note: "If pressed" }],
        learned: [],
      },
    }),
    page("blank", "secret", "The guild owns the lamps", {
      body: "## Players know\n\n",
      secret: { version: 1, learned: [{ id: "old", by: ["tam"], at: "x" }] },
    }),
  ].map((e) => [e.id, e]),
);
const read = (id) => structuredClone(files.get(id));
const list = () =>
  [...files.values()].map((e) => {
    const summary = structuredClone(e);
    delete summary.body;
    delete summary.version;
    return summary;
  });

window.calls = [];
window.loseAnswers = 0;
storage.listElements = async () => list();
storage.readElement = async (id) => read(id);
storage.previewSecret = async (id, by) => {
  const { body, secret } = files.get(id);
  const text = body.split("## Players know")[1].trim();
  return {
    title: secret.title ?? null,
    approve: secret.title && text ? `${secret.title}|${text}` : null,
    copies: text ? [{ to: by === "party" ? ["party"] : by, body: text }] : [],
  };
};
storage.editSecret = async ({ id, op }) => {
  window.calls.push(op);
  const file = files.get(id);
  const { secret } = file;
  const rows = (key) => (secret[key] ??= []);
  if (op.type === "setTitle") secret.title = op.title;
  if (op.type === "putSource") {
    let row = rows("sources").find((r) => r.id === op.row);
    if (!row) rows("sources").push((row = { id: op.row }));
    for (const key of ["element", "note", "closed"])
      if (op[key] !== undefined) row[key] = op[key];
  }
  if (op.type === "learn" && !rows("learned").some((r) => r.id === op.row))
    rows("learned").push({
      id: op.row,
      by: op.by,
      at: "x",
      ...(op.session && { session: op.session }),
      ...(op.via && { via: op.via }),
      ...(op.approve && { sent: true }),
    });
  if (op.type === "unlearn")
    secret.learned = rows("learned").filter((r) => r.id !== op.row);
  file.version = file.updatedAt = String(Number(file.version) + 1);
  if (window.loseAnswers-- > 0) throw Error("The host did not answer.");
  return read(id);
};
const campaign = {
  id: "fixture",
  path: "folder",
  name: "The Salt Road",
  players: [
    { id: "mira", name: "Mira", devices: [], gm: false },
    { id: "tam", name: "Tam", devices: [], gm: false },
    { id: "gm2", name: "Other GM", devices: [], gm: true },
  ],
};
storage.getCampaign = async () => structuredClone(campaign);
storage.addPlayer = async (id, name) => {
  campaign.players.push({ id, name, devices: [], gm: false });
  return { id, name };
};
window.record = (id) => structuredClone(files.get(id).secret);
useCampaignStore.setState({ campaign, elements: list() });

function Workspace() {
  const selected = useCampaignStore((s) => s.selected);
  const [view, setView] = React.useState(false);
  window.openPage = async (id) => {
    setView(false);
    await useCampaignStore.getState().select(id);
  };
  window.openView = () => setView(true);
  return view ? (
    <SecretsView onClose={() => setView(false)} />
  ) : selected ? (
    <ElementEditorFor key={selected.id} element={selected} />
  ) : null;
}
createRoot(document.getElementById("board")).render(
  <div className="min-h-0 flex-1 bg-ink-950 text-ink-100">
    <Workspace />
  </div>,
);
