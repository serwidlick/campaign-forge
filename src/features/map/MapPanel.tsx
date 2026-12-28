import L from "leaflet";
import {
  CloudFog,
  Footprints,
  Grid2x2Plus,
  Grid3x3,
  Hand,
  ImagePlus,
  LandPlot,
  Lock,
  LockOpen,
  MapPin,
  PencilRuler,
  Route as RouteIcon,
  Ruler,
  Scaling,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useTableStore } from "@/stores/table-store";
import { Button } from "@/components/Button";
import { confirmAction } from "@/lib/confirm";
import { errorMessage, storage } from "@/lib/tauri";
import { type Element } from "@/lib/types";
import { shownElement, useCampaignStore } from "@/stores/campaign-store";
import {
  DEFAULT_GRID,
  FIT_MODES,
  editMark,
  type MarkEdit,
  TERRITORY_LINK_KIND_ORDER,
  formatArea,
  formatDistance,
  newId,
  parentMapsOf,
  pathPixelLength,
  pixelDistance,
  polygonPixelArea,
  readMap,
  routeColor,
  routeSubPath,
  snapToRoute,
  subMapsOf,
  territoryColor,
  toArea,
  toDistance,
  type FitMode,
  type MapGrid,
  type MapPin as Pin,
  type MapRoute,
  type MapScale,
  type MapTerritory,
  type Point,
  type RouteSnap,
} from "./map-model";
import {
  drawingsUnreadable,
  editDrawings,
  playersReceive,
  paperPng,
  squaresBetween,
  type DrawingEdit,
} from "./drawing-model";
import {
  BlankMapForm,
  DrawingBar,
  type BlankMapChoice,
  type DrawingAudience,
} from "./DrawingTools";
import { useMapAnnotations } from "./leaflet-annotations";
import { SegmentButton, ToolButton } from "./MapToolButtons";
import { TravelSettingsPanel } from "./TravelSettings";
import { formatTravelTime, travelOf } from "./travel-model";
import {
  GridEditor,
  LinkSelect,
  RoutesList,
  RouteEditor,
  PinEditor,
  TerritoriesList,
  TerritoryEditor,
  MapNesting,
} from "./MapSidebar";
import { useMapView } from "./use-map-view";
import { useMapImport } from "./use-map-import";
import { useDrawingTools } from "./use-drawing-tools";
import { useMapTools } from "./use-map-tools";

const FogEditor = lazy(() => import("./FogEditor"));
const MAP_HEIGHT = 520;

/**
 * Image map with pins, routes, territories, a calibrated scale and a
 * measuring tool. A pin or territory linked to another map nests it. A
 * battle map can be started blank and drawn in place: walls, rooms, terrain.
 * Leaflet runs in CRS.Simple so coordinates are image pixels; we flip y so
 * stored points use a top-left origin like any image editor would.
 */
export function MapPanel({ element }: { element: Element }) {
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const saveElement = useCampaignStore((s) => s.saveElement);
  const navigate = useCampaignStore((s) => s.navigate);
  const refreshElements = useCampaignStore((s) => s.refreshElements);
  const setError = useCampaignStore((s) => s.setError);

  const data = useMemo(() => readMap(element), [element]);
  const travel = useMemo(() => travelOf(campaign), [campaign]);
  const parents = useMemo(
    () => parentMapsOf(element.id, elements),
    [element.id, elements],
  );

  const canEditFog = useTableStore(
    (s) =>
      !s.session ||
      (s.session.info.mapFogV1 === true && s.connection === "connected"),
  );
  const [fogOpen, setFogOpen] = useState(false);
  const [fogNotice, setFogNotice] = useState("");
  function closeFog(updated?: number) {
    setFogOpen(false);
    setFogNotice(
      updated === undefined
        ? ""
        : updated
          ? `Saved · Refresh sent to ${updated} screen${updated === 1 ? "" : "s"}`
          : "Map saved",
    );
    if (updated === undefined)
      queueMicrotask(
        () => void useCampaignStore.getState().reloadElement(element.id, true),
      );
  }
  const [locked, setLocked] = useState(false);
  const [pacesOpen, setPacesOpen] = useState(false);
  const persist = useCallback(
    (patch: Record<string, unknown>) => void saveElement(element.id, patch),
    [saveElement, element.id],
  );

  const saveMark = useCallback(
    (edit: MarkEdit) => {
      const state = useCampaignStore.getState();
      const current = shownElement(state, element.id);
      if (state.campaign?.id !== campaign?.id || current?.type !== "map")
        return;
      const patch = editMark(current, edit);
      if (!patch) {
        setError(
          "This map detail is missing or ambiguous. Check its ID and the saved map before editing.",
        );
        return;
      }
      return saveElement(element.id, patch);
    },
    [campaign?.id, element.id, saveElement, setError],
  );

  // What was drawn, erased or cleared since this map was opened, as the
  // edits that take each back. Older work is never undone by accident.
  const [history, setHistory] = useState<{
    map: string;
    undo: DrawingEdit[];
  }>({ map: element.id, undo: [] });
  const undoable = history.map === element.id ? history.undo : [];

  const saveDrawing = useCallback(
    (edit: DrawingEdit, remember = true) => {
      const state = useCampaignStore.getState();
      const current = shownElement(state, element.id);
      if (state.campaign?.id !== campaign?.id || current?.type !== "map")
        return;
      if (drawingsUnreadable(current)) {
        setError(
          "Nothing was saved: this map's drawings field is not a list. Correct or remove it in the map's file, then draw again.",
        );
        return;
      }
      const patch = editDrawings(current, edit);
      if (!patch) return;
      if (remember)
        setHistory((was) => ({
          map: element.id,
          undo: [...(was.map === element.id ? was.undo : []), patch.undo],
        }));
      return saveElement(element.id, { drawings: patch.drawings });
    },
    [campaign?.id, element.id, saveElement, setError],
  );
  function undoDrawing() {
    const last = undoable[undoable.length - 1];
    if (!last) return;
    setHistory({ map: element.id, undo: undoable.slice(0, -1) });
    void saveDrawing(last, false);
  }

  // Who is given a drawing the moment it is finished.
  const audience = useMemo((): DrawingAudience => {
    const page = element as Record<string, unknown>;
    // A fogged map is never a battle board, and is shown only once published.
    if ("fog" in page) return data.fog?.published ? "shared" : null;
    if (page.shared === true) return "shared";
    const fights = elements.filter((e) => {
      const battle = (e as Record<string, unknown>).battle;
      return (
        e.type === "encounter" &&
        !!battle &&
        typeof battle === "object" &&
        (battle as Record<string, unknown>).map === element.id
      );
    });
    if (fights.some((e) => (e as Record<string, unknown>).shared === true))
      return "board";
    return fights.length ? "screen" : null;
  }, [element, elements, data.fog]);
  const reach = useMemo(() => playersReceive(data.drawings), [data.drawings]);

  // The grid being adjusted is drawn before it is saved.
  const [gridDraft, setGridDraft] = useState<MapGrid | null>(null);
  const shown = useMemo(
    () => (gridDraft ? { ...data, grid: gridDraft } : data),
    [data, gridDraft],
  );

  const view = useMapView(shown, {
    elements,
    locked,
    readAsset: storage.readAsset,
    scope: "local",
    setError,
  });
  const { containerRef, mapRef, pages, layers, toLatLng, applyFit } = view;
  const {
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
  } = useMapTools(data.scale?.unit, saveMark, view);
  const { dropHint, setDropHint, importing, handleHtmlDrop, handleImport } =
    useMapImport(
      element,
      containerRef,
      fogOpen || (!canEditFog && "fog" in element),
    );
  const subMaps = useMemo(() => subMapsOf(data, pages), [data, pages]);

  // ---- Drawing ---------------------------------------------------------
  const [drawOpen, setDrawOpen] = useState(false);
  const draw = useDrawingTools(element.id, shown, view, saveDrawing);
  const closeDrawing = () => {
    draw.pick(null);
    setDrawOpen(false);
  };
  /** One of the map's own tools: the pencil goes back in its box. */
  const choose = (next: Parameters<typeof pickTool>[0]) => {
    closeDrawing();
    pickTool(next);
  };
  const [blankOpen, setBlankOpen] = useState(false);
  const [blankBusy, setBlankBusy] = useState(false);
  async function createBlank(choice: BlankMapChoice) {
    setBlankBusy(true);
    try {
      const picture = await storage.importMapImageBytes(
        element.id,
        paperPng(choice.width, choice.height, choice.paper),
      );
      // The picture is on disk now. If the map can no longer take it, say
      // where it is rather than leave a file nobody knows about.
      const used = () => {
        const state = useCampaignStore.getState();
        return (
          state.campaign?.id === campaign?.id &&
          shownElement(state, element.id)?.image === picture.path
        );
      };
      await saveElement(element.id, {
        image: picture.path,
        width: picture.width,
        height: picture.height,
        grid: choice.grid,
      });
      if (!used()) {
        setError(
          `The blank picture was saved as ${picture.path}, but this map was closed or changed before it could use it. Import that file into the map, or delete it from the campaign folder.`,
        );
        return;
      }
      setBlankOpen(false);
      // A blank sheet is for drawing on: hand over the wall tool.
      setDrawOpen(true);
      draw.pick("wall");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBlankBusy(false);
    }
  }

  useMapAnnotations(data, view, (id) => void navigate(id, { pane: false }), {
    active: tool === "pan" && !fogOpen && draw.tool === null,
    selection,
    select,
    movePin: (id, point) => saveMark({ group: "pins", id, patch: point }),
  });

  // ---- Measurement -----------------------------------------------------
  const measureRoute =
    data.routes.find((r) => r.id === measureRouteId) ?? data.routes[0] ?? null;

  const snaps = useMemo<[RouteSnap, RouteSnap] | null>(() => {
    if (measureMode !== "route" || !measureRoute || measure.length < 2) {
      return null;
    }
    const [a, b] = measure;
    if (!a || !b) return null;
    const s1 = snapToRoute(measureRoute.points, a);
    const s2 = snapToRoute(measureRoute.points, b);
    return s1 && s2 ? [s1, s2] : null;
  }, [measureMode, measureRoute, measure]);

  const measurePx =
    measureMode === "route"
      ? snaps
        ? Math.abs(snaps[0].along - snaps[1].along)
        : 0
      : pathPixelLength(measure);
  const measureDistance = data.scale ? toDistance(measurePx, data.scale) : null;
  const [measureFrom, measureTo] = measure;
  // On a battle map a straight measurement is also counted in squares.
  const squares =
    data.grid && measureMode === "crow" && measureFrom && measureTo
      ? squaresBetween(data.grid, measureFrom, measureTo)
      : null;
  const squaresLabel =
    squares === null ? "" : `${squares} square${squares === 1 ? "" : "s"}`;
  const measureLabel =
    measureDistance !== null && data.scale
      ? [squaresLabel, formatDistance(measureDistance, data.scale.unit)]
          .filter(Boolean)
          .join(" · ")
      : squaresLabel || `${Math.round(measurePx)} px`;

  // ---- Render drafts: route being drawn, measurement, scale points -----
  useEffect(() => {
    const layer = layers.drawing;
    layer.clearLayers();

    const dot = (p: Point, color: string, radius = 4) =>
      L.circleMarker(toLatLng(p), {
        radius,
        color,
        weight: 2,
        fillColor: "var(--color-ink-950)",
        fillOpacity: 1,
      }).addTo(layer);

    const dashed = (pts: Point[], color: string, label?: string) => {
      if (pts.length < 2) return;
      const line = L.polyline(pts.map(toLatLng), {
        color,
        weight: 2,
        dashArray: "6 4",
      }).addTo(layer);
      const last = pts[pts.length - 1];
      if (label && last) {
        line.bindTooltip(label, {
          permanent: true,
          direction: "right",
          className: "cf-measure-label",
        });
        line.openTooltip(toLatLng(last));
      }
    };

    // Route draft
    const draftColor = routeColor(data.routes.length);
    for (const p of routeDraft) dot(p, draftColor);
    dashed(routeDraft, draftColor);

    // Territory draft: the outline so far, plus a preview of the closed area.
    const tColor = territoryColor(data.territories.length);
    for (const p of territoryDraft) dot(p, tColor);
    dashed(territoryDraft, tColor);
    if (territoryDraft.length >= 3) {
      L.polygon(territoryDraft.map(toLatLng), {
        color: tColor,
        weight: 1,
        dashArray: "4 4",
        fillColor: tColor,
        fillOpacity: 0.15,
        interactive: false,
      }).addTo(layer);
    }

    // Measurement
    if (measureMode === "crow") {
      for (const p of measure) dot(p, "var(--color-ember-400)");
      dashed(
        measure,
        "var(--color-ember-400)",
        measure.length >= 2 ? measureLabel : undefined,
      );
    } else {
      for (const p of measure) dot(p, "var(--color-ember-400)", 3);
      if (snaps && measureRoute) {
        for (const s of snaps) dot(s.point, "var(--color-ink-100)", 5);
        // Thin leaders from each click to where it snapped on the route.
        const [a, b] = measure;
        if (a) dashed([a, snaps[0].point], "var(--color-ink-400)");
        if (b) dashed([b, snaps[1].point], "var(--color-ink-400)");
        const sub = routeSubPath(measureRoute.points, snaps[0], snaps[1]);
        const highlight = L.polyline(sub.map(toLatLng), {
          color: "var(--color-ink-100)",
          weight: 6,
          opacity: 0.9,
        }).addTo(layer);
        const end = sub[sub.length - 1];
        if (end) {
          highlight.bindTooltip(measureLabel, {
            permanent: true,
            direction: "right",
            className: "cf-measure-label",
          });
          highlight.openTooltip(toLatLng(end));
        }
      }
    }

    // Scale calibration
    for (const p of scalePoints) dot(p, "#7dd3fc");
    dashed(scalePoints, "#7dd3fc");
  }, [
    layers,
    routeDraft,
    measure,
    measureMode,
    measureLabel,
    snaps,
    measureRoute,
    scalePoints,
    territoryDraft,
    data.routes.length,
    data.territories.length,
    toLatLng,
  ]);

  // ---- Actions ----------------------------------------------------------
  function finishRoute(name: string) {
    if (routeDraft.length < 2) return;
    const route: MapRoute = {
      id: newId(),
      name: name.trim() || `Route ${data.routes.length + 1}`,
      color: routeColor(data.routes.length),
      points: routeDraft,
      shared: false,
    };
    if (!saveMark({ group: "routes", add: route })) return;
    setRouteDraft([]);
    setRouteNaming(null);
    setTool("pan");
    select({ group: "routes", id: route.id });
  }

  function deleteRoute(id: string) {
    if (!saveMark({ group: "routes", id, patch: null })) return;
    if (selection?.group === "routes" && selection.id === id) select(null);
    if (measureRouteId === id) setMeasureRouteId(null);
  }

  function finishTerritory(name: string, elementId: string | null) {
    if (territoryDraft.length < 3) return;
    const territory: MapTerritory = {
      id: newId(),
      name: name.trim(),
      color: territoryColor(data.territories.length),
      element: elementId,
      points: territoryDraft,
      shared: false,
    };
    if (!saveMark({ group: "territories", add: territory })) return;
    setTerritoryDraft([]);
    setTerritoryNaming(null);
    setTool("pan");
    select({ group: "territories", id: territory.id });
  }

  function deleteTerritory(id: string) {
    if (!saveMark({ group: "territories", id, patch: null })) return;
    if (selection?.group === "territories" && selection.id === id) select(null);
  }

  function zoomTo(points: Point[]) {
    if (points.length === 0) return;
    mapRef.current?.fitBounds(L.latLngBounds(points.map(toLatLng)), {
      padding: [40, 40],
      animate: true,
    });
  }

  /** New map for a pin's place, linked from the pin, then opened. */
  async function createSubMap(pin: Pin) {
    const name = pin.label.trim() || `${element.name} · detail`;
    try {
      const created = await storage.createElement("map", name, {});
      const saving = saveMark({
        group: "pins",
        id: pin.id,
        patch: { element: created.id },
      });
      await saving;
      if (useCampaignStore.getState().campaign?.id !== campaign?.id) return;
      await refreshElements();
      if (!saving || useCampaignStore.getState().campaign?.id !== campaign?.id)
        return;
      await navigate(created.id, { pane: false });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function applyScale() {
    const [a, b] = scalePoints;
    const distance = Number(scaleDraft?.distance);
    if (
      !a ||
      !b ||
      !scaleDraft ||
      !Number.isFinite(distance) ||
      distance <= 0
    ) {
      return;
    }
    const scale: MapScale = {
      pixels: Math.round(pixelDistance(a, b)),
      distance,
      unit: scaleDraft.unit.trim() || "miles",
    };
    persist({ scale });
    setScalePoints([]);
    setScaleDraft(null);
    setTool("pan");
  }

  const selectedPinId = selection?.group === "pins" ? selection.id : null;
  const selectedRouteId = selection?.group === "routes" ? selection.id : null;
  const selectedTerritoryId =
    selection?.group === "territories" ? selection.id : null;
  const selectedPin = data.pins.find((p) => p.id === selectedPinId) ?? null;
  const selectedRoute =
    data.routes.find((r) => r.id === selectedRouteId) ?? null;
  const selectedTerritory =
    data.territories.find((t) => t.id === selectedTerritoryId) ?? null;

  const hint =
    tool === "pin"
      ? "Click the map to place a pin"
      : tool === "route"
        ? "Click to add points · Enter or Finish when done"
        : tool === "territory"
          ? "Click around the area · Enter or Finish when done"
          : tool === "measure"
            ? measureMode === "crow"
              ? "Click a start and an end point"
              : data.routes.length === 0
                ? "Draw a route first"
                : "Click two points near the route"
            : tool === "scale"
              ? "Click two points a known distance apart"
              : null;

  // ---- UI ----------------------------------------------------------------
  return (
    <section className="rounded-lg border border-ink-800 bg-ink-900/60">
      <MapNesting
        parents={parents}
        subMaps={subMaps}
        onOpen={(id, pane) => void navigate(id, { pane })}
      />

      {fogOpen && (
        <Suspense
          fallback={
            <div role="status" className="p-2 text-xs">
              Opening fog editor…
            </div>
          }
        >
          <FogEditor element={element} done={closeFog} />
        </Suspense>
      )}
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-ink-800 px-2 py-1.5">
        <ToolButton
          active={tool === "pan" && draw.tool === null}
          onClick={() => choose("pan")}
          label="Pan"
        >
          <Hand size={14} />
        </ToolButton>
        <ToolButton
          active={tool === "pin"}
          onClick={() => choose("pin")}
          label="Add pin"
          disabled={!data.image}
        >
          <MapPin size={14} />
        </ToolButton>
        <ToolButton
          active={tool === "route"}
          onClick={() => choose("route")}
          label="Draw route"
          disabled={!data.image}
        >
          <RouteIcon size={14} />
        </ToolButton>
        <ToolButton
          active={tool === "territory"}
          onClick={() => choose("territory")}
          label="Draw territory"
          disabled={!data.image}
        >
          <LandPlot size={14} />
        </ToolButton>
        <ToolButton
          active={tool === "measure"}
          onClick={() => choose("measure")}
          label="Measure"
          disabled={!data.image}
        >
          <Ruler size={14} />
        </ToolButton>
        <ToolButton
          active={tool === "scale"}
          onClick={() => choose("scale")}
          label="Set scale"
          disabled={!data.image}
        >
          <Scaling size={14} />
        </ToolButton>

        <ToolButton
          active={!!gridDraft}
          onClick={() => {
            cancelTool();
            closeDrawing();
            setGridDraft(gridDraft ? null : (data.grid ?? DEFAULT_GRID));
          }}
          label="Grid"
          disabled={!data.image}
        >
          <Grid3x3 size={14} />
        </ToolButton>
        <ToolButton
          active={drawOpen}
          onClick={() => {
            cancelTool();
            setGridDraft(null);
            if (drawOpen) closeDrawing();
            else {
              setDrawOpen(true);
              draw.pick("wall");
            }
          }}
          label="Draw: walls, rooms and terrain"
          disabled={!data.image || fogOpen}
        >
          <PencilRuler size={14} />
        </ToolButton>

        <span className="mx-1 h-4 w-px bg-ink-800" />

        <ToolButton
          active={locked}
          onClick={() => setLocked((v) => !v)}
          label={
            locked
              ? "Unlock: allow panning past the image edges"
              : "Lock: keep the image in frame (pan only when zoomed in)"
          }
          disabled={!data.image}
        >
          {locked ? <Lock size={14} /> : <LockOpen size={14} />}
        </ToolButton>

        <select
          value={data.fit}
          onChange={(e) => {
            const fit = e.target.value as FitMode;
            persist({ fit });
            applyFit(fit);
          }}
          disabled={!data.image}
          title="How the image is framed"
          className="rounded-md border border-ink-700 bg-ink-900 px-1.5 py-1 text-xs text-ink-200 outline-none disabled:opacity-40"
        >
          {FIT_MODES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>

        <span className="ml-2 text-[11px] text-ink-500">
          {hint ??
            (data.scale
              ? `Scale: ${data.scale.pixels} px = ${formatDistance(data.scale.distance, data.scale.unit)}`
              : data.image
                ? "No scale set"
                : "")}
        </span>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          disabled={!data.image || !canEditFog || importing}
          title={
            canEditFog
              ? "Edit a private reveal and preview the saved player view"
              : "Connect to a host that supports fog of war."
          }
          className={data.fog ? "text-ember-300" : ""}
          onClick={() => {
            cancelTool();
            closeDrawing();
            setFogOpen(true);
          }}
        >
          <CloudFog size={15} />
          Fog of war
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setPacesOpen((v) => !v)}
          aria-pressed={pacesOpen}
          title="Travel paces for the whole campaign"
        >
          <Footprints size={14} /> Paces
        </Button>
        {!data.image && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setBlankOpen((v) => !v)}
            aria-pressed={blankOpen}
            disabled={importing}
            title="Start from a plain sheet with a grid and draw the map here"
          >
            <Grid2x2Plus size={14} /> Blank map
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void handleImport()}
          disabled={importing || ("fog" in element && !canEditFog)}
        >
          <ImagePlus size={14} />{" "}
          {importing
            ? "Importing…"
            : data.image
              ? "Replace image"
              : "Import image"}
        </Button>
      </div>

      {blankOpen && !data.image && (
        <BlankMapForm
          busy={blankBusy}
          onCreate={(choice) => void createBlank(choice)}
          onCancel={() => setBlankOpen(false)}
        />
      )}
      {drawOpen && data.image && (
        <DrawingBar
          tools={{
            ...draw,
            pick: (next) => {
              cancelTool();
              draw.pick(next);
            },
          }}
          count={data.drawings.length}
          hasGrid={!!data.grid}
          audience={audience}
          reach={reach}
          canUndo={undoable.length > 0}
          onUndo={undoDrawing}
          onClear={async () => {
            if (await confirmAction("Remove every drawing from this map?"))
              void saveDrawing({ clear: true });
          }}
        />
      )}

      {("fog" in element || fogNotice) && (
        <div
          role="status"
          className="flex flex-wrap gap-x-3 border-b border-ink-800 px-3 py-1.5 text-xs text-ink-300"
        >
          {data.fog === null ? (
            "Map covered · Check the saved fog format and artwork."
          ) : data.fog ? (
            <span>
              {data.fog.published ? "Published with fog" : "Private with fog"} ·{" "}
              {data.fog.revealed.length ? "Saved reveal" : "Fully covered"}
            </span>
          ) : null}
          {fogNotice && <span className="text-ember-200">{fogNotice}</span>}
        </div>
      )}
      {/* Map */}
      <div
        className="relative"
        style={{ height: MAP_HEIGHT }}
        onDragOver={(e) => {
          e.preventDefault();
          setDropHint(true);
        }}
        onDragLeave={() => setDropHint(false)}
        onDrop={(e) => void handleHtmlDrop(e)}
      >
        <div ref={containerRef} className="h-full w-full" />
        {!data.image && !dropHint && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-sm text-ink-600">
            <span>Import an image to start this map.</span>
            <span className="text-xs text-ink-700">
              You can also drop an image here from Explorer or a browser, or
              press Blank map to draw a battle map from scratch.
            </span>
          </div>
        )}
        {dropHint && (
          <div className="pointer-events-none absolute inset-0 z-[1000] flex items-center justify-center border-2 border-dashed border-ember-500 bg-ink-950/70 text-sm text-ember-200">
            Drop to {data.image ? "replace" : "set"} the map image
          </div>
        )}
      </div>

      {gridDraft && (
        <GridEditor
          grid={gridDraft}
          saved={!!data.grid}
          onPreview={setGridDraft}
          onSave={(grid) => {
            persist({ grid });
            setGridDraft(null);
          }}
          onCancel={() => setGridDraft(null)}
        />
      )}

      {/* Travel paces (campaign setting) */}
      {pacesOpen && (
        <TravelSettingsPanel
          unit={data.scale?.unit ?? "miles"}
          onClose={() => setPacesOpen(false)}
        />
      )}

      {/* Route drawing */}
      {tool === "route" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (routeNaming === null) {
              if (routeDraft.length >= 2) setRouteNaming("");
            } else {
              finishRoute(routeNaming);
            }
          }}
          className="flex items-center gap-2 border-t border-ink-800 px-3 py-2 text-xs"
        >
          {routeNaming === null ? (
            <>
              <span className="text-ink-400">
                {routeDraft.length} point{routeDraft.length === 1 ? "" : "s"}
                {routeDraft.length >= 2 && data.scale && (
                  <>
                    {" "}
                    ·{" "}
                    {formatDistance(
                      toDistance(pathPixelLength(routeDraft), data.scale),
                      data.scale.unit,
                    )}
                  </>
                )}
              </span>
              <span className="flex-1" />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRouteDraft((pts) => pts.slice(0, -1))}
                disabled={routeDraft.length === 0}
              >
                Undo point
              </Button>
              <Button size="sm" type="submit" disabled={routeDraft.length < 2}>
                Finish route
              </Button>
              <Button size="sm" variant="ghost" onClick={cancelTool}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <span className="text-ink-400">Name this route</span>
              <input
                autoFocus
                value={routeNaming}
                onChange={(e) => setRouteNaming(e.target.value)}
                placeholder={`Route ${data.routes.length + 1}`}
                className="w-56 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500"
              />
              <Button size="sm" type="submit">
                Save route
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setRouteNaming(null)}
              >
                Back
              </Button>
            </>
          )}
        </form>
      )}

      {/* Territory drawing */}
      {tool === "territory" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (territoryNaming === null) {
              if (territoryDraft.length >= 3) {
                setTerritoryNaming({ name: "", element: null });
              }
            } else {
              finishTerritory(territoryNaming.name, territoryNaming.element);
            }
          }}
          className="flex flex-wrap items-center gap-2 border-t border-ink-800 px-3 py-2 text-xs"
        >
          {territoryNaming === null ? (
            <>
              <span className="text-ink-400">
                {territoryDraft.length} point
                {territoryDraft.length === 1 ? "" : "s"}
                {territoryDraft.length >= 3 && data.scale && (
                  <>
                    {" "}
                    ·{" "}
                    {formatArea(
                      toArea(polygonPixelArea(territoryDraft), data.scale),
                      data.scale.unit,
                    )}
                  </>
                )}
              </span>
              <span className="flex-1" />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setTerritoryDraft((pts) => pts.slice(0, -1))}
                disabled={territoryDraft.length === 0}
              >
                Undo point
              </Button>
              <Button
                size="sm"
                type="submit"
                disabled={territoryDraft.length < 3}
              >
                Finish territory
              </Button>
              <Button size="sm" variant="ghost" onClick={cancelTool}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <span className="text-ink-400">Name</span>
              <input
                autoFocus
                value={territoryNaming.name}
                onChange={(e) =>
                  setTerritoryNaming({
                    ...territoryNaming,
                    name: e.target.value,
                  })
                }
                placeholder="Leave blank to use the linked element's name"
                className="w-64 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none placeholder:text-ink-600 focus:border-ember-500"
              />
              <span className="text-ink-400">Belongs to</span>
              <LinkSelect
                value={territoryNaming.element}
                onChange={(id) =>
                  setTerritoryNaming({ ...territoryNaming, element: id })
                }
                elements={elements}
                excludeId={element.id}
                order={TERRITORY_LINK_KIND_ORDER}
                className="w-56"
              />
              <Button size="sm" type="submit">
                Save territory
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setTerritoryNaming(null)}
              >
                Back
              </Button>
            </>
          )}
        </form>
      )}

      {/* Scale entry */}
      {tool === "scale" && scaleDraft && scalePoints.length === 2 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyScale();
          }}
          className="flex items-end gap-2 border-t border-ink-800 px-3 py-2"
        >
          <span className="text-xs text-ink-400">
            Those two points are{" "}
            <span className="font-mono text-ink-200">
              {Math.round(pixelDistance(scalePoints[0]!, scalePoints[1]!))} px
            </span>{" "}
            apart. That is
          </span>
          <input
            autoFocus
            type="number"
            min={0}
            step="any"
            value={scaleDraft.distance}
            onChange={(e) =>
              setScaleDraft({ ...scaleDraft, distance: e.target.value })
            }
            className="w-24 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500"
          />
          <input
            value={scaleDraft.unit}
            onChange={(e) =>
              setScaleDraft({ ...scaleDraft, unit: e.target.value })
            }
            className="w-24 rounded-md border border-ink-700 bg-ink-900 px-2 py-1 text-sm outline-none focus:border-ember-500"
          />
          <Button size="sm" type="submit">
            Set scale
          </Button>
          <Button size="sm" variant="ghost" onClick={cancelTool}>
            Cancel
          </Button>
        </form>
      )}

      {/* Measurement */}
      {tool === "measure" && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-ink-800 px-3 py-2 text-xs">
          <div className="flex overflow-hidden rounded-md border border-ink-700">
            <SegmentButton
              active={measureMode === "crow"}
              onClick={() => {
                setMeasureMode("crow");
                setMeasure([]);
              }}
            >
              As the crow flies
            </SegmentButton>
            <SegmentButton
              active={measureMode === "route"}
              onClick={() => {
                setMeasureMode("route");
                setMeasure([]);
              }}
              disabled={data.routes.length === 0}
            >
              Along a route
            </SegmentButton>
          </div>
          {measureMode === "route" && data.routes.length > 1 && (
            <select
              value={measureRoute?.id ?? ""}
              onChange={(e) => {
                setMeasureRouteId(e.target.value);
                setMeasure([]);
              }}
              className="rounded-md border border-ink-700 bg-ink-900 px-1.5 py-1 text-xs text-ink-200 outline-none"
            >
              {data.routes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
          {measure.length >= 2 && (measureMode === "crow" || snaps) ? (
            <>
              <span className="text-ink-200">{measureLabel}</span>
              {measureDistance !== null ? (
                travel.paces.map((m) => (
                  <span key={m.id} className="text-ink-400">
                    {m.label || "Pace"}:{" "}
                    <span className="text-ink-200">
                      {formatTravelTime(
                        measureDistance,
                        m.perDay,
                        travel.hoursPerDay,
                      )}
                    </span>
                  </span>
                ))
              ) : (
                <span className="text-ink-500">
                  Set a scale to see distance and travel time.
                </span>
              )}
            </>
          ) : (
            <span className="text-ink-500">{hint}</span>
          )}
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={() => setMeasure([])}>
            Clear
          </Button>
        </div>
      )}

      {/* All routes */}
      {data.routes.length > 0 && tool !== "route" && (
        <RoutesList
          routes={data.routes}
          scale={data.scale}
          travel={travel}
          selectedId={selectedRouteId}
          onSelect={(route) => {
            setTool("pan");
            select({ group: "routes", id: route.id });
            if (route.points.length >= 2) zoomTo(route.points);
          }}
          onMeasure={(route) => {
            setMeasureRouteId(route.id);
            setMeasureMode("route");
            setMeasure([]);
            setTool("measure");
          }}
          onDelete={(route) => deleteRoute(route.id)}
        />
      )}

      {/* All territories */}
      {data.territories.length > 0 && tool !== "territory" && (
        <TerritoriesList
          territories={data.territories}
          pages={pages}
          scale={data.scale}
          selectedId={selectedTerritoryId}
          onSelect={(t) => {
            setTool("pan");
            select({ group: "territories", id: t.id });
            zoomTo(t.points);
          }}
          onDelete={(t) => deleteTerritory(t.id)}
        />
      )}

      {/* Selected territory */}
      {selectedTerritory && tool === "pan" && (
        <TerritoryEditor
          key={selectedTerritory.id}
          territory={selectedTerritory}
          elements={elements}
          currentMapId={element.id}
          scale={data.scale}
          onChange={(patch) =>
            saveMark({ group: "territories", id: selectedTerritory.id, patch })
          }
          onDelete={() => deleteTerritory(selectedTerritory.id)}
          onOpen={(id, pane) => void navigate(id, { pane })}
        />
      )}

      {/* Selected route */}
      {selectedRoute && tool === "pan" && (
        <RouteEditor
          key={selectedRoute.id}
          map={element}
          route={selectedRoute}
          scale={data.scale}
          travel={travel}
          onChange={(patch) =>
            saveMark({ group: "routes", id: selectedRoute.id, patch })
          }
          onDelete={() => deleteRoute(selectedRoute.id)}
          onMeasure={() => {
            setMeasureRouteId(selectedRoute.id);
            setMeasureMode("route");
            setMeasure([]);
            setTool("measure");
          }}
        />
      )}

      {/* Selected pin */}
      {selectedPin && tool === "pan" && (
        <PinEditor
          key={selectedPin.id}
          pin={selectedPin}
          elements={elements}
          currentMapId={element.id}
          onChange={(patch) =>
            saveMark({ group: "pins", id: selectedPin.id, patch })
          }
          onDelete={() => {
            if (saveMark({ group: "pins", id: selectedPin.id, patch: null }))
              select(null);
          }}
          onOpen={(id, pane) => void navigate(id, { pane })}
          onCreateSubMap={() => void createSubMap(selectedPin)}
        />
      )}
    </section>
  );
}
