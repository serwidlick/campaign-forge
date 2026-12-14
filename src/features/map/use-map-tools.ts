import type L from "leaflet";
import type { useMapView } from "./use-map-view";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_PIN_COLOR,
  newId,
  type MarkEdit,
  type MarkSelection,
  type MapPin as Pin,
  type Point,
} from "./map-model";

type Tool = "pan" | "pin" | "route" | "territory" | "measure" | "scale";
type MeasureMode = "crow" | "route";

export function useMapTools(
  unit: string | undefined,
  saveMark: (edit: MarkEdit) => Promise<void> | undefined,
  view: ReturnType<typeof useMapView>,
) {
  const { containerRef, mapRef, fromLatLng } = view;
  const [tool, setTool] = useState<Tool>("pan");
  const [selection, select] = useState<MarkSelection | null>(null);
  const [routeDraft, setRouteDraft] = useState<Point[]>([]);
  const [routeNaming, setRouteNaming] = useState<string | null>(null);
  const [territoryDraft, setTerritoryDraft] = useState<Point[]>([]);
  const [territoryNaming, setTerritoryNaming] = useState<{
    name: string;
    element: string | null;
  } | null>(null);
  const [measureMode, setMeasureMode] = useState<MeasureMode>("crow");
  const [measureRouteId, setMeasureRouteId] = useState<string | null>(null);
  const [measure, setMeasure] = useState<Point[]>([]);
  const [scalePoints, setScalePoints] = useState<Point[]>([]);
  const [scaleDraft, setScaleDraft] = useState<{
    distance: string;
    unit: string;
  } | null>(null);
  // Mirrors for Leaflet handlers, which would otherwise close over stale state.
  const toolRef = useRef<Tool>("pan");
  useEffect(() => {
    toolRef.current = tool;
  }, [tool]);

  // ---- Clicks per tool --------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const onClick = (e: L.LeafletMouseEvent) => {
      const p = fromLatLng(e.latlng);
      switch (toolRef.current) {
        case "pin": {
          const pin: Pin = {
            id: newId(),
            x: p.x,
            y: p.y,
            label: "",
            element: null,
            shared: false,
            icon: "dot",
            color: DEFAULT_PIN_COLOR,
          };
          if (!saveMark({ group: "pins", add: pin })) return;
          select({ group: "pins", id: pin.id });
          setTool("pan");
          break;
        }
        case "route":
          setRouteDraft((pts) => [...pts, p]);
          break;
        case "territory":
          setTerritoryDraft((pts) => [...pts, p]);
          break;
        case "measure":
          // Two points: a third click starts a new measurement.
          setMeasure((pts) => (pts.length >= 2 ? [p] : [...pts, p]));
          break;
        case "scale":
          setScalePoints((pts) => {
            const next = [...pts, p].slice(-2);
            if (next.length === 2) {
              setScaleDraft({
                distance: "",
                unit: unit ?? "miles",
              });
            }
            return next;
          });
          break;
        default:
          select(null);
      }
    };
    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [mapRef, fromLatLng, saveMark, unit]);

  useEffect(() => {
    containerRef.current?.classList.toggle("cf-tool-active", tool !== "pan");
  }, [containerRef, tool]);

  const cancelTool = useCallback(() => {
    setTool("pan");
    setMeasure([]);
    setScalePoints([]);
    setScaleDraft(null);
    setRouteDraft([]);
    setRouteNaming(null);
    setTerritoryDraft([]);
    setTerritoryNaming(null);
  }, []);

  // Escape cancels; Enter finishes a route or territory being drawn.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "Escape") cancelTool();
      if (e.key === "Enter" && toolRef.current === "route") {
        setRouteDraft((pts) => {
          if (pts.length >= 2) setRouteNaming("");
          return pts;
        });
      }
      if (e.key === "Enter" && toolRef.current === "territory") {
        setTerritoryDraft((pts) => {
          if (pts.length >= 3) setTerritoryNaming({ name: "", element: null });
          return pts;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cancelTool]);

  function pickTool(next: Tool) {
    cancelTool();
    setTool(next === tool ? "pan" : next);
  }

  return {
    tool,
    setTool,
    selection,
    select,
    routeDraft,
    setRouteDraft,
    routeNaming,
    setRouteNaming,
    territoryDraft,
    setTerritoryDraft,
    territoryNaming,
    setTerritoryNaming,
    measureMode,
    setMeasureMode,
    measureRouteId,
    setMeasureRouteId,
    measure,
    setMeasure,
    scalePoints,
    setScalePoints,
    scaleDraft,
    setScaleDraft,
    cancelTool,
    pickTool,
  };
}
