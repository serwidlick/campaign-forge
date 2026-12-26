import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { ElementEditorFor } from "@/features/bible/ElementEditorFor";
import { GraphPanel } from "@/features/graph/GraphPanel";
import { storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

// The GM's editor and graph with their real store. Only the files are
// mocked: `files` is what is on disk, and the test may change it there.
const query = new URLSearchParams(location.search);
const page = (id, name, type = "character", extra = {}) => ({
  id,
  name,
  type,
  tags: [],
  links: [],
  body: "Text.",
  path: `elements/${type}/${id}.md`,
  version: "1",
  updatedAt: "2026-12-24T10:00:00Z",
  ...extra,
});
const large = Number(query.get("pages") ?? 0);
const files = large
  ? Array.from({ length: large }, (_, i) =>
      page("p" + i, "Page " + i, i % 3 ? "character" : "faction", {
        links: ["p" + ((i * 7 + 1) % large)],
        relations: [
          { element: "p" + (i >> 2), label: "serves", inverse: "served by" },
        ],
      }),
    )
  : [
      page("ivel", "Harbourmaster Ivel"),
      page("dara", "Dara", "character", { shared: true }),
      page("court", "The Drowned Court", "faction", { links: ["ivel"] }),
    ];
window.files = files;
const copy = (value) => structuredClone(value);
storage.listElements = async () =>
  files.map(({ body: _body, version: _version, ...rest }) => copy(rest));
storage.listTrash = async () => window.trash ?? [];
storage.readElement = async (id) => copy(files.find((f) => f.id === id));
storage.saveElement = async (input) => {
  const at = files.findIndex((f) => f.id === input.id);
  const file = files[at];
  if (input.baseVersion !== file.version)
    throw new Error("conflict: element changed");
  const { id, type, path, links, updatedAt } = file;
  files[at] = {
    ...copy(input.extra),
    ...{ id, type, path, links, updatedAt },
    ...{ name: input.name, tags: input.tags, body: input.body },
    version: String(Number(file.version) + 1),
  };
  return copy(files[at]);
};
window.store = useCampaignStore;
useCampaignStore.setState({
  campaign: { id: "c", path: "folder", name: "The Salt Road", extra: {} },
});
if (query.has("old"))
  useTableStore.setState({ session: { gm: true, info: { mapFogV1: true } } });

function App() {
  const selected = useCampaignStore((s) => s.selected);
  const revision = useCampaignStore((s) => s.revisions[s.selectedId] ?? 0);
  return query.has("graph") ? (
    <GraphPanel />
  ) : (
    selected && (
      <ElementEditorFor key={selected.id + revision} element={selected} />
    )
  );
}
await useCampaignStore.getState().refreshElements();
if (!query.has("graph")) await useCampaignStore.getState().select("ivel");
createRoot(document.getElementById("board")).render(
  <div className="min-h-0 flex-1 bg-ink-950 text-ink-100">
    <App />
  </div>,
);
window.ready = true;
