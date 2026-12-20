import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMapImage } from "./use-map-image";
import type { ElementSummary } from "@/lib/types";
import {
  portraitOf,
  usePortraitUrls,
  type AssetLoader,
} from "@/features/images/portrait-model";
import { TERRITORY_PANE } from "./leaflet-annotations";
import {
  fitZoom,
  fromMapPoint,
  gridLines,
  toMapPoint,
  type FitMode,
  type MapData,
  type Point,
} from "./map-model";

type Options = {
  elements: ElementSummary[];
  readAsset: AssetLoader;
  scope: "local" | "player";
  locked?: boolean;
  setError?: (message: string) => void;
};

const GRID_PANE = "cf-grid";
const SVG = "http://www.w3.org/2000/svg";

// The GM, player and fog preview use the same viewport. The caller must
// supply its own asset reader. A player view never falls back to GM files.
export function useMapView(
  data: MapData,
  { elements, readAsset, scope, locked = false, setError }: Options,
) {
  const imageUrl = useMapImage(data.image, readAsset, setError);
  const pages = useMemo(
    () => new Map(elements.map((page) => [page.id, page])),
    [elements],
  );
  const pinPortraitPaths = useMemo(() => {
    const paths = new Set<string>();
    for (const pin of data.pins) {
      const page = pin.element && pages.get(pin.element);
      const path = page && portraitOf(page);
      if (path) paths.add(path);
    }
    return [...paths];
  }, [data.pins, pages]);
  const pinPortraits = usePortraitUrls(pinPortraitPaths, scope, readAsset);

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const overlayRef = useRef<L.ImageOverlay | null>(null);
  const [layers] = useState(() => ({
    territories: L.layerGroup(),
    routes: L.layerGroup(),
    pins: L.layerGroup(),
    drawing: L.layerGroup(),
  }));

  const height = data.height ?? 0;
  const toLatLng = useCallback(
    (p: Point): L.LatLngExpression => toMapPoint(height, p),
    [height],
  );
  const fromLatLng = useCallback(
    (ll: L.LatLng): Point => fromMapPoint(height, ll),
    [height],
  );

  // ---- Create the Leaflet map once -------------------------------------
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;
    const map = L.map(el, {
      crs: L.CRS.Simple,
      minZoom: -8,
      maxZoom: 4,
      zoomSnap: 0.1,
      zoomDelta: 0.5,
      wheelPxPerZoomLevel: 120,
      attributionControl: false,
      doubleClickZoom: false,
      // Solid bounds: the view stops at maxBounds instead of bouncing back.
      maxBoundsViscosity: 1,
    });
    // Between Leaflet's tile (200) and overlay (400) panes. Redrawing
    // a territory must never put it above a road or intercept its click.
    map.createPane(TERRITORY_PANE).style.zIndex = "350";
    // Above the image, below every mark, and never in the way of a click.
    const gridPane = map.createPane(GRID_PANE);
    gridPane.style.zIndex = "300";
    gridPane.style.pointerEvents = "none";
    for (const layer of Object.values(layers)) layer.addTo(map);
    mapRef.current = map;
    // A TV remote has only arrows: tell its navigation, and the hint it
    // shows, that arrows pan this map while it has focus.
    if (map.keyboard.enabled()) el.dataset.keyboardPan = "";

    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(el);
    return () => {
      observer.disconnect();
      delete el.dataset.keyboardPan;
      map.remove();
      mapRef.current = null;
    };
  }, [layers]);

  // ---- Framing ----------------------------------------------------------
  const applyFit = useCallback(
    (mode: FitMode) => {
      const map = mapRef.current;
      const el = containerRef.current;
      if (!map || !el || !data.width || !data.height) return;
      const zoom = fitZoom(
        mode,
        el.clientWidth,
        el.clientHeight,
        data.width,
        data.height,
      );
      const containZoom = fitZoom(
        "contain",
        el.clientWidth,
        el.clientHeight,
        data.width,
        data.height,
      );
      map.setMinZoom(Math.min(zoom, containZoom) - 1);
      map.setView([data.height / 2, data.width / 2], zoom, { animate: false });
    },
    [data.width, data.height],
  );

  // Swap the overlay when the image changes, then frame it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    overlayRef.current?.remove();
    overlayRef.current = null;
    if (!imageUrl || !data.width || !data.height) return;
    const bounds = L.latLngBounds([0, 0], [data.height, data.width]);
    overlayRef.current = L.imageOverlay(imageUrl, bounds, {
      pane: "tilePane",
    }).addTo(map);
    applyFit(data.fit);
  }, [imageUrl, data.width, data.height, data.fit, applyFit]);

  // ---- Grid -----------------------------------------------------------
  // One path in image pixels, stretched with the image. The stroke does
  // not scale, so lines stay one screen pixel wide at any zoom.
  const gridSize = data.grid?.size ?? 0;
  const gridX = data.grid?.offsetX ?? 0;
  const gridY = data.grid?.offsetY ?? 0;
  const gridColor = data.grid?.color ?? "";
  useEffect(() => {
    const map = mapRef.current;
    const width = data.width;
    const height = data.height;
    if (!map || !imageUrl || !width || !height || !gridSize) return;
    const lines = gridLines(
      { size: gridSize, offsetX: gridX, offsetY: gridY, color: gridColor },
      width,
      height,
    );
    if (!lines) return;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    const path = document.createElementNS(SVG, "path");
    path.setAttribute(
      "d",
      lines.xs.map((x) => `M${x} 0V${height}`).join("") +
        lines.ys.map((y) => `M0 ${y}H${width}`).join(""),
    );
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", gridColor);
    path.setAttribute("stroke-opacity", "0.55");
    path.setAttribute("stroke-width", "1");
    path.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(path);
    const overlay = L.svgOverlay(
      svg,
      [
        [0, 0],
        [height, width],
      ],
      { pane: GRID_PANE, interactive: false },
    ).addTo(map);
    return () => {
      // On unmount the map has already been removed along with its panes.
      if (mapRef.current === map) overlay.remove();
    };
  }, [imageUrl, data.width, data.height, gridSize, gridX, gridY, gridColor]);

  // ---- Lock: the image can never leave the frame -----------------------
  // Locked, the pan limit is the image itself: when the whole image is in
  // view there is nothing to pan, and when zoomed in you can pan only as far
  // as its edges. Unlocked, there is slack around the image. Zoom is never
  // affected either way.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !data.width || !data.height) return;
    const bounds = L.latLngBounds([0, 0], [data.height, data.width]);
    map.setMaxBounds(locked ? bounds : bounds.pad(0.75));
  }, [locked, data.width, data.height, imageUrl]);

  return {
    containerRef,
    mapRef,
    pages,
    layers,
    toLatLng,
    fromLatLng,
    applyFit,
    imageUrl,
    pinPortraits,
  };
}
