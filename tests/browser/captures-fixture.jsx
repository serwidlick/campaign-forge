import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { CaptureBar } from "@/features/capture/CaptureBar";
import { CapturesPanel } from "@/features/capture/CapturesPanel";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { CaptureButton } from "@/features/capture/CaptureBar";
import { captures, storage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useCaptureStore } from "@/stores/capture-store";

// A GM's window over a pretend host: only the storage calls are mocked.
const lines = [];
window.saved = lines;
window.keys = [];
window.broken = false;
const list = () => ({
  lines: structuredClone(lines),
  unrecognised: 1,
  unreadable: [],
});
captures.list = async () => list();
captures.append = async (_campaign, line) => {
  if (window.broken) throw new Error("access denied");
  const saved = {
    ...line,
    date: line.time.slice(0, 10),
    time: line.time.slice(11),
    settled: false,
    outcome: null,
    copies: 1,
    otherTexts: [],
  };
  lines.push(saved);
  return saved;
};
const page = {
  id: "ledger",
  type: "lore",
  name: "The missing ledger",
  tags: [],
  links: [],
  updatedAt: "2026-12-24",
  body: "Old",
  version: "v1",
};
const pages = [page];
window.pages = pages;
const pageOf = (id) => pages.find((p) => p.id === id);
captures.prepareSort = async (_c, target, refs, confirmed) => {
  const { type, body, version } = pageOf(target);
  // Only the entries made here are private.
  const agreed = confirmed || type === "journal";
  const added = refs.filter((r) => !body.includes(r.text));
  return {
    body: agreed ? [body, ...added.map((r) => "- " + r.text)].join("\n") : null,
    baseVersion: version,
    added: added.length,
    readers: type === "journal" ? null : { everyone: true, players: [] },
  };
};
/** A day whose file can't be written. The files before it still are. */
window.stuck = null;
captures.settle = async (_c, refs, outcome) => {
  for (const line of lines)
    if (refs.some((r) => r.id === line.id)) {
      if (line.date === window.stuck) throw new Error("access denied");
      line.settled = outcome.type !== "waiting";
      line.outcome =
        outcome.type === "sorted"
          ? { ...outcome, name: pageOf(outcome.id).name }
          : null;
    }
  return list();
};
window.earlier = (text) => {
  lines.unshift({
    id: "e0000001",
    date: "2026-12-01",
    time: "20:14:32+00:00",
    text,
    settled: false,
    outcome: null,
    copies: 1,
    otherTexts: [],
  });
  return useCaptureStore.getState().refresh();
};
storage.readElement = async (id) => structuredClone(pageOf(id));
storage.saveElement = async (input) =>
  structuredClone(Object.assign(pageOf(input.id), input, { version: "v2" }));
storage.listElements = async () => structuredClone(pages);
storage.createElement = async (type, name, extra) => {
  const made = { ...page, ...extra, id: "n" + pages.length, type, name };
  pages.push({ ...made, body: "", version: "v1" });
  return structuredClone(pageOf(made.id));
};

window.addEventListener("keydown", (e) => window.keys.push(e.key));
useCampaignStore.setState({
  campaign: { id: "c", path: "/c", name: "The Salt Road" },
  elements: [page],
});

function Desk() {
  const [dialog, setDialog] = React.useState(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-ink-950 text-ink-100">
      <div className="flex gap-2 p-2">
        <input aria-label="Notes" defaultValue="The harbour at dusk" />
        <input aria-label="Other" />
        <div contentEditable aria-label="Page" suppressContentEditableWarning>
          Ivel waits by the ropewalk
        </div>
        <button onClick={() => setDialog("plain")}>Plain dialog</button>
        <button onClick={() => setDialog("playing")}>Playing</button>
      </div>
      <div className="min-h-0 flex-1">
        <CapturesPanel onClose={() => {}} />
      </div>
      <CaptureBar />
      {dialog && (
        <SceneDialog
          title={dialog}
          close={() => setDialog(null)}
          flush
          width="w-[50rem] h-[30rem]"
          emergency={
            <div className="ml-auto">
              {dialog === "playing" && <CaptureButton spot="dialog" />}
            </div>
          }
        >
          <p className="p-4">A dialog</p>
        </SceneDialog>
      )}
    </div>
  );
}
createRoot(document.getElementById("board")).render(
  <React.StrictMode>
    <Desk />
  </React.StrictMode>,
);
