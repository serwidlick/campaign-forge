import type { Point } from "@/features/map/map-model";
import { frameSize, viewport, type Layer } from "./editor-layers";
import { sourceById, type Scene, type SceneItem, type Sources } from "./model";

type Picture = Extract<Layer, { src: string }>;
export interface MapMark {
  key: string;
  label: string;
  target?: string;
  action: "Open map" | "Open page" | "Focus";
  points: Point[];
}

// Use the host's filtered indexes. The GM's original array also contains
// private and malformed marks, so its ordering cannot identify these links.
export function mapMarks(
  picture: Picture,
  sources: Sources,
  currentId: string,
) {
  const { annotations, navigation } = picture;
  if (!annotations) return [];
  // A map also has a handout. Prefer the map when both are available.
  function resolveTarget(id?: string) {
    if (!id || id === currentId) return;
    const map = sourceById(sources.map, id);
    if (map?.publicLink) return { name: map.name, action: "Open map" as const };
    const page = sourceById(sources.handout, id);
    if (page?.publicLink)
      return { name: page.name, action: "Open page" as const };
  }
  const result: MapMark[] = [];
  const add = (
    kind: string,
    index: number,
    points: Point[],
    caption?: string,
  ) => {
    const key = kind + ":" + index;
    const link = navigation?.[key];
    const target = link?.elementId;
    const destination = resolveTarget(target);
    result.push({
      key,
      points,
      label:
        caption ||
        link?.label ||
        destination?.name ||
        kind[0]!.toUpperCase() + kind.slice(1) + " " + (index + 1),
      target: destination && target,
      action: destination?.action ?? "Focus",
    });
  };
  annotations.pins.forEach((pin, i) => add("pin", i, [pin], pin.label));
  annotations.territories.forEach((area, i) =>
    add("territory", i, area.points, area.label),
  );
  annotations.routes.forEach((route, i) => add("route", i, route.points));
  return result;
}

// Like the GM map's zoom-to-selection, leave space around the full boundary.
export function focusMark(
  item: SceneItem,
  canvas: Scene["canvas"],
  picture: Picture,
  mark: MapMark,
): SceneItem {
  if (item.locked || !mark.points.length) return item;
  const { width, height } = frameSize(canvas, item.rect);
  const { scale } = viewport({ ...item, view: null }, width, height, picture);
  const xs = mark.points.map((p) => p.x);
  const ys = mark.points.map((p) => p.y);
  const left = Math.min(...xs),
    right = Math.max(...xs);
  const top = Math.min(...ys),
    bottom = Math.max(...ys);
  const zoom =
    mark.points.length === 1
      ? Math.max(2, item.view?.zoom ?? 1)
      : (0.85 * Math.min(width / (right - left), height / (bottom - top))) /
        scale;
  return {
    ...item,
    view: {
      center: [
        (left + right) / (2 * picture.width),
        (top + bottom) / (2 * picture.height),
      ],
      zoom: Math.min(8, Math.max(1, zoom)),
    },
  };
}

type Stop = Pick<SceneItem, "sourceId" | "fit" | "view">;

// This trail belongs to the editor, never to a scene file or a live frame.
// Restoring only the camera keeps any subsequent frame resize or move.
export function visitMap(item: SceneItem, trail: Stop[], target: string) {
  const current = trail.findIndex((s) => s.sourceId === item.sourceId);
  const prior = current < 0 ? [] : trail.slice(0, current);
  const { sourceId, fit, view } = item;
  const existing = prior.find((s) => s.sourceId === target);
  const destination: Stop = existing ?? {
    sourceId: target,
    fit: "contain",
    view: null,
  };
  return {
    item: { ...item, ...destination },
    trail: existing
      ? [...prior, { sourceId, fit, view }]
      : [...prior, { sourceId, fit, view }, destination],
  };
}

export function parentView(item: SceneItem, trail: Stop[]) {
  const index = trail.findIndex((s) => s.sourceId === item.sourceId);
  return index > 0 ? trail[index - 1] : undefined;
}
