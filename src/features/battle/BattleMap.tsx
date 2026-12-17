import L from "leaflet";
import { useEffect, useEffectEvent, useMemo, useState } from "react";

import type { Cell } from "@/features/encounters/encounter-model";
import {
  initialOf,
  usePortraitUrls,
  type AssetLoader,
} from "@/features/images/portrait-model";
import { readMap, type Point } from "@/features/map/map-model";
import { useMapView } from "@/features/map/use-map-view";
import type { ElementSummary } from "@/lib/types";

import {
  cellAt,
  cellCorner,
  cellOnMap,
  TOKEN_DRAG_TYPE,
  type Token,
} from "./battle-model";

const TOKEN_PANE = "cf-tokens";
const SVG = "http://www.w3.org/2000/svg";
const NO_PAGES: ElementSummary[] = [];
let clipIds = 0;

function svgNode(name: string, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs))
    node.setAttribute(key, String(value));
  return node;
}

// Drawn in a 100-unit box and stretched over the token's cell, so a token is
// always exactly one square at any zoom. Text is set with textContent only.
function tokenArt(token: Token, portrait: string | undefined) {
  const svg = svgNode("svg", { viewBox: "0 0 100 100" }) as SVGSVGElement;
  svg.style.opacity = token.down ? "0.45" : "1";
  svg.style.cursor = token.movable ? "grab" : "default";
  svg.style.touchAction = "none";
  if (token.acting)
    svg.append(
      svgNode("circle", {
        cx: 50,
        cy: 50,
        r: 48,
        fill: "none",
        stroke: "#f2c14e",
        "stroke-width": 4,
      }),
    );
  svg.append(
    svgNode("circle", {
      cx: 50,
      cy: 50,
      r: 41,
      fill: "#14161c",
      stroke: token.color,
      "stroke-width": 6,
    }),
  );
  if (portrait) {
    const id = `cf-token-clip-${++clipIds}`;
    const clip = svgNode("clipPath", { id });
    clip.append(svgNode("circle", { cx: 50, cy: 50, r: 38 }));
    svg.append(
      clip,
      svgNode("image", {
        href: portrait,
        x: 12,
        y: 12,
        width: 76,
        height: 76,
        preserveAspectRatio: "xMidYMid slice",
        "clip-path": `url(#${id})`,
      }),
    );
  } else {
    const initial = svgNode("text", {
      x: 50,
      y: 52,
      fill: "#e8e6e1",
      "font-size": 44,
      "font-weight": 600,
      "text-anchor": "middle",
      "dominant-baseline": "middle",
    });
    initial.textContent = initialOf(token.name);
    svg.append(initial);
  }
  return svg;
}

function nameLabel(text: string) {
  const label = document.createElement("span");
  label.textContent = text;
  return label;
}

/**
 * A battle map: the map's image and grid with one token per placed
 * combatant. Tokens the viewer may move are dragged and snap to a cell on
 * release. Who may move what is decided by the caller.
 */
export function BattleMap({
  board,
  tokens,
  readAsset,
  scope,
  onMove,
  onDropToken,
  height = 480,
}: {
  /** A map page, or the board a table serves with an encounter: anything
   * with the image, size and grid of a map. */
  board: Record<string, unknown>;
  tokens: Token[];
  readAsset: AssetLoader;
  scope: "local" | "player";
  onMove: (id: string, cell: Cell) => void;
  /** A combatant dragged in from outside the map, by id. */
  onDropToken?: (id: string, cell: Cell) => void;
  height?: number;
}) {
  // World-map marks have no place on a battle board.
  const data = useMemo(
    () => ({ ...readMap(board), pins: [], routes: [], territories: [] }),
    [board],
  );
  const view = useMapView(data, { elements: NO_PAGES, readAsset, scope });
  const { containerRef, mapRef, toLatLng, fromLatLng, imageUrl } = view;
  const { grid, width, height: imageHeight } = data;

  const portraitPaths = useMemo(
    () => tokens.flatMap((t) => (t.portrait ? [t.portrait] : [])),
    [tokens],
  );
  const portraits = usePortraitUrls(portraitPaths, scope, readAsset);

  const [layer] = useState(() => L.layerGroup());
  useEffect(() => {
    const leaflet = mapRef.current;
    if (!leaflet) return;
    if (!leaflet.getPane(TOKEN_PANE))
      leaflet.createPane(TOKEN_PANE).style.zIndex = "620";
    layer.addTo(leaflet);
    return () => {
      layer.remove();
    };
  }, [layer, mapRef]);

  const moved = useEffectEvent(onMove);
  const ready = !!imageUrl && !!grid && !!width && !!imageHeight;

  useEffect(() => {
    const leaflet = mapRef.current;
    layer.clearLayers();
    if (!leaflet || !ready || !grid || !width || !imageHeight) return;

    const boundsAt = (corner: Point) =>
      L.latLngBounds(
        toLatLng({ x: corner.x, y: corner.y + grid.size }),
        toLatLng({ x: corner.x + grid.size, y: corner.y }),
      );

    for (const token of tokens) {
      const home = cellCorner(grid, token.cell);
      const art = tokenArt(
        token,
        token.portrait ? portraits[token.portrait] : undefined,
      );
      const overlay = L.svgOverlay(art, boundsAt(home), {
        pane: TOKEN_PANE,
        interactive: true,
      })
        .bindTooltip(nameLabel(token.name), {
          direction: "top",
          className: "cf-pin-label",
        })
        .addTo(layer);
      if (!token.movable) continue;

      // Leaflet must not pan the map or read a click while a token moves.
      L.DomEvent.disableClickPropagation(art as unknown as HTMLElement);
      let grab: { pointer: Point; corner: Point } | null = null;
      let corner = home;
      const pointAt = (e: PointerEvent) =>
        fromLatLng(leaflet.mouseEventToLatLng(e));
      const release = (e: PointerEvent) => {
        grab = null;
        art.style.cursor = "grab";
        if (art.hasPointerCapture(e.pointerId))
          art.releasePointerCapture(e.pointerId);
        leaflet.dragging.enable();
      };
      art.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        art.setPointerCapture(e.pointerId);
        leaflet.dragging.disable();
        overlay.closeTooltip();
        art.style.cursor = "grabbing";
        grab = { pointer: pointAt(e), corner };
      });
      art.addEventListener("pointermove", (e) => {
        if (!grab) return;
        const at = pointAt(e);
        corner = {
          x: grab.corner.x + at.x - grab.pointer.x,
          y: grab.corner.y + at.y - grab.pointer.y,
        };
        overlay.setBounds(boundsAt(corner));
      });
      art.addEventListener("pointerup", (e) => {
        if (!grab) return;
        release(e);
        const cell = cellAt(grid, {
          x: corner.x + grid.size / 2,
          y: corner.y + grid.size / 2,
        });
        const allowed = cellOnMap(grid, width, imageHeight, cell);
        corner = allowed ? cellCorner(grid, cell) : home;
        overlay.setBounds(boundsAt(corner));
        if (allowed && (cell[0] !== token.cell[0] || cell[1] !== token.cell[1]))
          moved(token.id, cell);
      });
      art.addEventListener("pointercancel", (e) => {
        if (!grab) return;
        release(e);
        corner = home;
        overlay.setBounds(boundsAt(home));
      });
    }
  }, [
    layer,
    mapRef,
    ready,
    grid,
    width,
    imageHeight,
    tokens,
    portraits,
    toLatLng,
    fromLatLng,
  ]);

  function cellUnder(e: React.DragEvent): Cell | null {
    const leaflet = mapRef.current;
    if (!leaflet || !grid || !width || !imageHeight) return null;
    const cell = cellAt(
      grid,
      fromLatLng(leaflet.mouseEventToLatLng(e.nativeEvent)),
    );
    return cellOnMap(grid, width, imageHeight, cell) ? cell : null;
  }

  return (
    <div
      className="relative overflow-hidden rounded-lg border border-ink-800 bg-ink-900/60"
      style={{ height }}
      onDragOver={(e) => {
        if (!onDropToken || !e.dataTransfer.types.includes(TOKEN_DRAG_TYPE))
          return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(TOKEN_DRAG_TYPE);
        if (!onDropToken || !id) return;
        e.preventDefault();
        const cell = cellUnder(e);
        if (cell) onDropToken(id, cell);
      }}
    >
      <div ref={containerRef} className="h-full w-full" />
      {!data.image && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-ink-600">
          This map has no image yet.
        </div>
      )}
    </div>
  );
}
