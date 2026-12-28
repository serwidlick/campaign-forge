import type L from "leaflet";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  DEFAULT_DRAWING_COLOR,
  drawingAt,
  isClosed,
  newDrawingId,
  simplifyStroke,
  snapToGrid,
  withoutRepeats,
  type DrawingEdit,
  type DrawingKind,
  type MapDrawing,
} from "./drawing-model";
import type { MapData, Point } from "./map-model";
import type { useMapView } from "./use-map-view";

export type DrawTool = DrawingKind | "erase";
export type DrawWeight = 0 | 1 | 2;

export interface DrawStyle {
  color: string;
  weight: DrawWeight;
  fill: boolean;
  /** New drawings are kept from players. */
  hidden: boolean;
  /** Points land on the grid's corners, edges and centres. */
  snap: boolean;
}

/** A line's width as a share of one square: thin, medium, thick. */
const WEIGHTS = [0.06, 0.12, 0.25] as const;

/** The width a new line is saved with, in image pixels. */
export function lineWidth(data: MapData, weight: DrawWeight) {
  // Without a grid, a "square" is a thirtieth of the picture's long side.
  const square =
    data.grid?.size ?? Math.max(data.width ?? 0, data.height ?? 0) / 30;
  return Math.max(1, Math.round(square * WEIGHTS[weight]));
}

/** Tools that are drawn by holding the button and dragging. */
function isDragged(tool: DrawTool | null) {
  return tool === "stroke" || tool === "rect" || tool === "ellipse";
}

// "GM only" is remembered for each map on this computer, so a GM sketching
// secrets on a map players can see does not have to tick it again every
// time the tools open. It is a choice about the tool, not campaign content.
const gmOnlyKey = (map: string) => `cf.draw.gm-only.${map}`;
function readGmOnly(map: string) {
  try {
    return localStorage.getItem(gmOnlyKey(map)) === "1";
  } catch {
    return false;
  }
}
function writeGmOnly(map: string, on: boolean) {
  try {
    if (on) localStorage.setItem(gmOnlyKey(map), "1");
    else localStorage.removeItem(gmOnlyKey(map));
  } catch {
    // Without storage the choice still holds while the map is open.
  }
}

/**
 * The GM's drawing tools on a map. Walls and areas are clicked out corner by
 * corner; strokes, rectangles and ellipses are dragged, with a mouse, a pen
 * or a finger; the eraser removes the drawing under a click. The shape in
 * progress is shown over the saved ones, and nothing is written until it is
 * finished.
 */
export function useDrawingTools(
  /** The map's id: what "GM only" is remembered for. */
  mapId: string,
  data: MapData,
  view: ReturnType<typeof useMapView>,
  save: (edit: DrawingEdit) => Promise<void> | undefined,
) {
  const { containerRef, mapRef, fromLatLng, showDraft } = view;
  const [tool, setTool] = useState<DrawTool | null>(null);
  const [look, setLook] = useState<Omit<DrawStyle, "hidden">>({
    color: DEFAULT_DRAWING_COLOR,
    weight: 1,
    fill: false,
    snap: true,
  });
  const [gmOnly, setGmOnly] = useState<Record<string, boolean>>({});
  const hidden = gmOnly[mapId] ?? readGmOnly(mapId);
  const style = useMemo<DrawStyle>(() => ({ ...look, hidden }), [look, hidden]);
  const setStyle = useCallback(
    ({ hidden: next, ...rest }: DrawStyle) => {
      setLook(rest);
      writeGmOnly(mapId, next);
      setGmOnly((known) => ({ ...known, [mapId]: next }));
    },
    [mapId],
  );

  // Corners placed so far, and where the pointer is now.
  const [points, setPoints] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  // The drag as the pointer made it. Moves can arrive faster than they are
  // drawn, so the state above may be behind when the button is let go.
  const drag = useRef<Point[] | null>(null);

  const width = lineWidth(data, style.weight);
  const snapping = style.snap && !!data.grid;

  const reset = useCallback(() => {
    setPoints([]);
    setCursor(null);
    drag.current = null;
  }, []);

  const pick = useCallback(
    (next: DrawTool | null) => {
      reset();
      setTool(next);
    },
    [reset],
  );

  /** Image pixels under one screen pixel at the current zoom. */
  const pixel = () => {
    const map = mapRef.current;
    return map ? 1 / map.getZoomScale(map.getZoom(), 0) : 1;
  };

  const place = (where: L.LatLng): Point => {
    const at = fromLatLng(where);
    return snapping && data.grid && tool !== "stroke" && tool !== "erase"
      ? snapToGrid(data.grid, at)
      : at;
  };
  /** Where a pointer is on the map, or null before the map exists. */
  const under = (e: PointerEvent) => {
    const map = mapRef.current;
    return map ? place(map.mouseEventToLatLng(e)) : null;
  };

  const shape = (kind: DrawingKind, at: Point[]): MapDrawing => ({
    id: newDrawingId(),
    kind,
    points: at,
    color: style.color,
    width,
    fill: style.fill && isClosed(kind),
    hidden: style.hidden,
  });

  /** Saves the shape in progress if it is one, and starts afresh. */
  const finish = (at = points) => {
    const kind = tool;
    reset();
    if (!kind || kind === "erase") return;
    if (kind === "stroke")
      at = simplifyStroke(withoutRepeats(at), Math.max(0.75, pixel() * 1.5));
    else if (kind === "wall" || kind === "area") at = withoutRepeats(at);
    else {
      const [a, b] = at;
      // A rectangle or ellipse needs a size in both directions.
      if (!a || !b || a.x === b.x || a.y === b.y) return;
      at = [a, b];
    }
    if (at.length < (kind === "area" ? 3 : 2)) return;
    void save({ add: shape(kind, at) });
  };
  const onFinish = useEffectEvent(() => finish());

  // Pointer events, so a pen or a finger drags a shape like a mouse does.
  const onDown = useEffectEvent((e: PointerEvent) => {
    if (!isDragged(tool) || !e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // The zoom buttons sit on the map and are not part of it.
    if ((e.target as Element | null)?.closest?.(".leaflet-control")) return;
    const at = under(e);
    if (!at) return;
    e.preventDefault();
    try {
      containerRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // A pointer that cannot be captured still draws while over the map.
    }
    drag.current = [at];
    setPoints([at]);
    setCursor(null);
  });

  /** A slow hand makes hundreds of points a pixel apart. Keep one in two. */
  const apart = (line: Point[], at: Point) => {
    const last = line[line.length - 1];
    return !last || Math.hypot(at.x - last.x, at.y - last.y) >= pixel() * 2;
  };

  const onMove = useEffectEvent((e: PointerEvent) => {
    if (tool === null || tool === "erase" || !e.isPrimary) return;
    const at = under(e);
    if (!at) return;
    if (!isDragged(tool)) {
      if (points.length) setCursor(at);
      return;
    }
    if (!drag.current) return;
    if (tool !== "stroke") return setCursor(at);
    if (!apart(drag.current, at)) return;
    drag.current = [...drag.current, at];
    setPoints(drag.current);
  });

  const onRelease = useEffectEvent((e: PointerEvent) => {
    const line = drag.current;
    if (!line || !e.isPrimary) return;
    const at = under(e);
    // A cancelled touch (the system took it) is not a finished shape.
    if (e.type === "pointercancel" || !at) return reset();
    finish(tool !== "stroke" || apart(line, at) ? [...line, at] : line);
  });

  const onClick = useEffectEvent((e: L.LeafletMouseEvent) => {
    if (tool === "erase") {
      const hit = drawingAt(data.drawings, fromLatLng(e.latlng), pixel() * 6);
      if (hit) void save({ remove: hit.id });
    } else if (tool === "wall" || tool === "area") {
      const at = place(e.latlng);
      setPoints((line) => [...line, at]);
      setCursor(at);
    }
  });

  const undoCorner = () => {
    if (drag.current) drag.current = drag.current.slice(0, -1);
    setPoints((line) => line.slice(0, -1));
  };

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (tool === null) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "Enter") finish();
    else if (e.key === "Backspace") undoCorner();
    else if (e.key === "Escape") {
      // The first press drops the shape, the next puts the tool away.
      if (points.length) reset();
      else setTool(null);
    }
  });

  const active = tool !== null;
  const dragged = isDragged(tool);
  useEffect(() => {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container || !active) return;
    container.addEventListener("pointerdown", onDown);
    container.addEventListener("pointermove", onMove);
    // Captured on the way down, so letting go outside the map still ends it.
    container.addEventListener("pointerup", onRelease);
    container.addEventListener("pointercancel", onRelease);
    map.on("click", onClick);
    map.on("dblclick", onFinish);
    window.addEventListener("keydown", onKey);
    container.classList.add("cf-draw-active");
    // A dragged shape must not drag the map, or scroll the page under a
    // finger, along with it.
    const touchAction = container.style.touchAction;
    if (dragged) {
      map.dragging.disable();
      container.style.touchAction = "none";
    }
    return () => {
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("pointerup", onRelease);
      container.removeEventListener("pointercancel", onRelease);
      map.off("click", onClick);
      map.off("dblclick", onFinish);
      window.removeEventListener("keydown", onKey);
      container.classList.remove("cf-draw-active");
      if (dragged) {
        map.dragging.enable();
        container.style.touchAction = touchAction;
      }
    };
  }, [mapRef, containerRef, active, dragged]);

  // The shape in progress, once there is enough of it to draw. An area with
  // two corners is still a line.
  const draft = useMemo((): MapDrawing | null => {
    if (tool === null || tool === "erase") return null;
    const at = cursor ? [...points, cursor] : points;
    if (at.length < 2) return null;
    const kind = tool === "area" && at.length < 3 ? "wall" : tool;
    if ((kind === "rect" || kind === "ellipse") && at.length !== 2) return null;
    return {
      id: "draft",
      kind,
      points: at,
      color: style.color,
      width,
      fill: style.fill && isClosed(kind),
      hidden: style.hidden,
    };
  }, [tool, points, cursor, style, width]);

  useEffect(() => {
    showDraft(draft);
    return () => {
      showDraft(null);
    };
  }, [showDraft, draft]);

  return {
    tool,
    pick,
    style,
    setStyle,
    /** Corners placed so far for a wall or an area. */
    corners: tool === "wall" || tool === "area" ? points.length : 0,
    finish: () => finish(),
    undoCorner,
    snapping,
  };
}
