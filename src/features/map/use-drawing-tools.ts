import type L from "leaflet";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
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

/**
 * The GM's drawing tools on a map. Walls and areas are clicked out corner by
 * corner; strokes, rectangles and ellipses are dragged; the eraser removes
 * the drawing under a click. The shape in progress is shown over the saved
 * ones, and nothing is written until it is finished.
 */
export function useDrawingTools(
  data: MapData,
  view: ReturnType<typeof useMapView>,
  save: (edit: DrawingEdit) => Promise<void> | undefined,
) {
  const { containerRef, mapRef, fromLatLng, showDraft } = view;
  const [tool, setTool] = useState<DrawTool | null>(null);
  const [style, setStyle] = useState<DrawStyle>({
    color: DEFAULT_DRAWING_COLOR,
    weight: 1,
    fill: false,
    hidden: false,
    snap: true,
  });
  // Corners placed so far, and where the pointer is now.
  const [points, setPoints] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [dragging, setDragging] = useState(false);

  const width = lineWidth(data, style.weight);
  const snapping = style.snap && !!data.grid;

  const reset = useCallback(() => {
    setPoints([]);
    setCursor(null);
    setDragging(false);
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

  const place = (e: L.LeafletMouseEvent): Point => {
    const at = fromLatLng(e.latlng);
    return snapping && data.grid && tool !== "stroke" && tool !== "erase"
      ? snapToGrid(data.grid, at)
      : at;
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
  const finish = (end?: Point) => {
    const kind = tool;
    reset();
    if (!kind || kind === "erase") return;
    let at = end ? [...points, end] : points;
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

  const onDown = useEffectEvent((e: L.LeafletMouseEvent) => {
    if (!isDragged(tool) || e.originalEvent.button !== 0) return;
    setPoints([place(e)]);
    setCursor(null);
    setDragging(true);
  });

  const onMove = useEffectEvent((e: L.LeafletMouseEvent) => {
    if (tool === null || tool === "erase") return;
    const at = place(e);
    if (!isDragged(tool)) {
      if (points.length) setCursor(at);
      return;
    }
    if (!dragging) return;
    if (tool !== "stroke") return setCursor(at);
    const last = points[points.length - 1];
    // A slow hand makes hundreds of points a pixel apart. Keep one in two.
    if (!last || Math.hypot(at.x - last.x, at.y - last.y) >= pixel() * 2)
      setPoints((line) => [...line, at]);
  });

  const onClick = useEffectEvent((e: L.LeafletMouseEvent) => {
    if (tool === "erase") {
      const hit = drawingAt(data.drawings, fromLatLng(e.latlng), pixel() * 6);
      if (hit) void save({ remove: hit.id });
    } else if (tool === "wall" || tool === "area") {
      const at = place(e);
      setPoints((line) => [...line, at]);
      setCursor(at);
    }
  });

  const onRelease = useEffectEvent(() => {
    if (dragging) finish(tool === "stroke" ? undefined : (cursor ?? undefined));
  });

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (tool === null) return;
    const target = e.target as HTMLElement | null;
    if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    if (e.key === "Enter") finish();
    else if (e.key === "Backspace") setPoints((line) => line.slice(0, -1));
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
    if (!map || !active) return;
    map.on("mousedown", onDown);
    map.on("mousemove", onMove);
    map.on("click", onClick);
    map.on("dblclick", onFinish);
    // The button may be let go outside the map.
    window.addEventListener("mouseup", onRelease);
    window.addEventListener("keydown", onKey);
    container?.classList.add("cf-draw-active");
    // A dragged shape must not drag the map along with it.
    if (dragged) map.dragging.disable();
    return () => {
      map.off("mousedown", onDown);
      map.off("mousemove", onMove);
      map.off("click", onClick);
      map.off("dblclick", onFinish);
      window.removeEventListener("mouseup", onRelease);
      window.removeEventListener("keydown", onKey);
      container?.classList.remove("cf-draw-active");
      if (dragged) map.dragging.enable();
    };
  }, [mapRef, containerRef, active, dragged]);

  // The shape in progress, once there is enough of it to draw. An area with
  // two corners is still a line.
  const draft = useMemo((): MapDrawing | null => {
    if (tool === null || tool === "erase") return null;
    const at =
      cursor && (tool !== "stroke" || !dragging) ? [...points, cursor] : points;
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
  }, [tool, points, cursor, dragging, style, width]);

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
    undoCorner: () => setPoints((line) => line.slice(0, -1)),
    snapping,
  };
}
