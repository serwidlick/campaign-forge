import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { SceneScreens } from "@/features/scenes/screen-context";
import { createScreenController } from "@/features/table/screen-controller";
import { MapPanel } from "@/features/map/MapPanel";
import { useCampaignStore } from "@/stores/campaign-store";
import { useTableStore } from "@/stores/table-store";

const board = createRoot(document.getElementById("board"));
window.closeBoard = () => board.unmount();
const canvas = document.createElement("canvas");
canvas.width = 500;
canvas.height = 250;
const surface = canvas.getContext("2d");
surface.fillStyle = "#527160";
surface.fillRect(0, 0, 250, 250);
surface.fillStyle = "#3b5697";
surface.fillRect(250, 0, 250, 250);
const data = canvas.toDataURL().split(",")[1];
window.picture = () =>
  Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer;
window.actions = [];
window.connection = (connection) => useTableStore.setState({ connection });
const legacy = location.search.includes("legacy");
useTableStore.setState({
  session: { gm: true, info: { mapFogV1: !legacy } },
  connection: "connected",
});
let page = {
  id: "map",
  name: "Bridge",
  type: "map",
  version: "saved",
  body: "",
  tags: [],
  links: [],
  shared: true,
  width: 500,
  height: 250,
  image: "assets/maps/a.png",
  pins: [],
};
const marks = {
  routes: [
    {
      id: "coast",
      name: "Coast <road>",
      audience: [],
      shared: true,
      color: "#7dd3fc",
      points: [
        { x: -20, y: 105 },
        { x: 160, y: 105 },
        { x: 260, y: 125 },
      ],
    },
  ],
  territories: [
    {
      id: "wood",
      name: "Wood <west>",
      color: "#6fcf8a",
      shared: true,
      points: [
        { x: -10, y: 80 },
        { x: 220, y: 80 },
        { x: 220, y: 190 },
        { x: -10, y: 190 },
      ],
    },
  ],
};
if (location.search.includes("details")) {
  Object.assign(page, structuredClone(marks));
  page.routes[0].points[0].survey = "original";
  page.routes.push({
    id: "incomplete",
    shared: true,
    element: "",
    points: [{ x: 4 }, null],
  });
}
const multiple = location.search.includes("multiple");
let second = { ...page, id: "second", name: "Inn" };
window.saveMap = ({ id, extra, baseVersion }) => {
  const target = id === page.id ? page : second;
  if (baseVersion !== target.version) throw new Error("Stale map edit");
  const saved = {
    ...target,
    ...structuredClone(extra),
    version: crypto.randomUUID(),
  };
  if (target === page) page = saved;
  else second = saved;
  return structuredClone(saved);
};
window.second = () => second;
window.imports = [];
window.importMap = async (mapId, file) => {
  window.imports.push(mapId);
  if (window.delayImport)
    await new Promise((done) => {
      window.finishImport = done;
    });
  return { path: "assets/maps/" + file, width: 500, height: 250 };
};
window.dropListeners = new Set();
window.dropOver = (type, index) => {
  const target = document.querySelectorAll(".leaflet-container")[index];
  const rect = target?.getBoundingClientRect();
  const position = rect
    ? {
        x: (rect.left + 100) * devicePixelRatio,
        y: (rect.top + 90) * devicePixelRatio,
      }
    : { x: 0, y: 0 };
  for (const listen of window.dropListeners)
    listen({ payload: { type, paths: ["b.png"], position } });
};
window.current = () => page;
window.project = async (input) => {
  window.actions.push(input);
  if (input.action !== "fog") throw Error("Only the map fixture is active.");
  if (input.operation === "discard") return {};
  if (input.baseVersion !== page.version) throw Error("Wrong base version");
  if (input.operation === "begin") {
    const token = crypto.randomUUID();
    window.lastBegin = token;
    if (window.delayBegin)
      await new Promise((resolve) => {
        window.finishBegin = resolve;
      });
    return {
      token,
      imageDigest: "d".repeat(64),
      width: 500,
      height: 250,
      mime: "image/png",
      data,
      needsReset: false,
      revealed: structuredClone(page.fog?.revealed ?? []),
    };
  }
  if (input.operation === "keep") return {};
  if (input.operation === "preview" && window.delayPreview)
    await new Promise((resolve) => {
      window.finishPreview = resolve;
    });
  if (input.operation === "preview")
    return {
      data,
      annotations: {
        ...marks,
        pins: [{ id: "gate", x: 200, y: 100, label: "Gate", shared: true }],
      },
    };
  if (input.operation === "apply" && window.rejectNext) {
    window.rejectNext = false;
    throw Error("Test conflict");
  }
  const shared = page.shared || page.fog?.published;
  page = { ...page, version: crypto.randomUUID(), shared: false };
  if (input.operation === "apply")
    page.fog = {
      imageDigest: input.imageDigest,
      version: 1,
      published: shared,
      revealed: input.revealed,
    };
  if (input.operation === "private" && page.fog) page.fog.published = false;
  if (input.operation === "disable") delete page.fog;
  if (input.operation === "replace") {
    page.image = input.image;
    page.fog.revealed = [];
  }
  return {
    element: structuredClone(page),
    updated: input.operation === "apply" ? 2 : 0,
  };
};
useCampaignStore.setState({
  campaign: { id: "fixture", name: "Test room" },
  selectedId: page.id,
  selected: page,
  elements: multiple ? [page, second] : [page],
  loaded: multiple ? { second } : {},
  paneIds: multiple ? ["second"] : [],
});
const receiver = createScreenController(async (command) => {
  window.actions.push(command);
  return {
    epoch: "fixture",
    revision: 4,
    groupRevision: 4,
    target: 1,
    display: "blank",
    phase: "connected",
    screens: [{ target: 1, phase: "connected", display: "blank", revision: 4 }],
  };
});
receiver.state.setState({
  status: {
    epoch: "fixture",
    revision: 3,
    groupRevision: 3,
    target: 1,
    display: "showing",
    phase: "connected",
    screens: [
      { target: 1, phase: "connected", display: "showing", revision: 3 },
    ],
  },
});
function Fixture() {
  const element = useCampaignStore((s) => s.selected);
  const other = useCampaignStore((s) => s.loaded.second);
  return (
    <SceneScreens.Provider value={{ controller: receiver, hosting: true }}>
      {other ? (
        <div className="grid grid-cols-2">
          <MapPanel element={element} />
          <MapPanel element={other} />
        </div>
      ) : (
        <MapPanel element={element} />
      )}
    </SceneScreens.Provider>
  );
}
board.render(
  <React.StrictMode>
    <Fixture />
  </React.StrictMode>,
);
