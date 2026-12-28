import React from "react";
import "@/index.css";
import { createRoot } from "react-dom/client";
import { BattleMap } from "@/features/battle/BattleMap";
import { MapPanel } from "@/features/map/MapPanel";
import { PlayerHome } from "@/features/player/PlayerHome";
import { useCampaignStore } from "@/stores/campaign-store";

// A new, empty map as the GM sees it, and beside it the board a player is
// given for a fight on that map and the map's card on their Home.
let page = {
  id: "map",
  name: "Cellar",
  type: "map",
  version: "saved",
  body: "",
  tags: [],
  links: [],
};
let picture = null;
window.current = () => page;
window.picture = () => picture.slice(0);
window.importBytes = (id, base64) => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  picture = bytes.buffer;
  // A PNG states its size right after its signature.
  const header = new DataView(picture);
  return {
    path: "assets/maps/" + id + ".png",
    width: header.getUint32(16),
    height: header.getUint32(20),
  };
};
window.saveMap = ({ extra, baseVersion }) => {
  if (baseVersion !== page.version) throw new Error("Stale map edit");
  const { id, name, type, body, tags, links } = page;
  page = {
    id,
    name,
    type,
    body,
    tags,
    links,
    ...structuredClone(extra),
    version: crypto.randomUUID(),
  };
  return structuredClone(page);
};
const show = () =>
  useCampaignStore.setState({ selected: page, elements: [page] });
// The map is shared with the players, as the GM would from its page.
window.share = () => {
  page = { ...page, shared: true };
  show();
};
// A drawing that was on the map before it was opened this time.
window.older = (row) => {
  page = { ...page, drawings: [row, ...(page.drawings ?? [])] };
  show();
};
useCampaignStore.setState({
  campaign: { id: "fixture", name: "Test room" },
  selectedId: page.id,
  selected: page,
  elements: [page],
  loaded: {},
  paneIds: [],
});

// The host decides what a player is sent (table/share/drawing.rs). Here the
// one rule that matters to the picture stands in for it: hidden rows stay.
function boardOf(map) {
  if (!map.image || !map.grid) return null;
  const { image, width, height, grid } = map;
  const drawings = (map.drawings ?? []).filter((row) => !row.hidden);
  return { image, width, height, grid, drawings };
}

function Fixture() {
  const element = useCampaignStore((s) => s.selected);
  const board = boardOf(element);
  return (
    <>
      <MapPanel element={element} />
      {board && (
        <div data-testid="player" className="mt-4">
          <BattleMap
            board={board}
            tokens={[]}
            readAsset={async () => window.picture()}
            scope="player"
            onMove={() => {}}
            height={300}
          />
        </div>
      )}
      {board && (
        <div data-testid="home" className="mt-4">
          <PlayerHome
            source={{
              elements: [{ ...element, ...board }],
              readElement: async () => null,
              readAsset: async () => window.picture(),
            }}
            title="Test room"
            showing={null}
            unread={[]}
            updated={[]}
            narrow={false}
            onOpen={() => {}}
            onView={() => {}}
            onNew={() => {}}
            onUpdated={() => {}}
            onSearch={() => {}}
          />
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("board")).render(
  <React.StrictMode>
    <Fixture />
  </React.StrictMode>,
);
