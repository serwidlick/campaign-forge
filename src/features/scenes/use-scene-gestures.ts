import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type PointerEvent,
} from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import { anyDetails } from "./map-details";
import {
  frameSize,
  layerKey,
  peekMap,
  type Annotations,
} from "./editor-layers";
import type { MapNavigation } from "./use-scene-map";
import { dragFrames, keys, move, type Gesture } from "./gestures";
import { arrangeSelection, movable, type Guides } from "./arrangement";
import { mapAspect, useMapWheel, zoomAtPointer } from "./use-map-wheel";
import {
  describe,
  hasCamera,
  placeholderAction,
  zoomMap,
  type Scene,
  type SceneItem,
  type Source,
  type Sources,
} from "./model";

export interface CanvasProps {
  scene: Scene;
  navigation: MapNavigation;
  sources: Sources;
  selected?: string;
  select: (id?: string) => void;
  update: (item: SceneItem, merge?: boolean) => void;
  onMoving: (active: boolean) => void;
}

export interface EditorActions {
  group: string[];
  snap: boolean;
  videoEditing: boolean;
  toggle: (id: string) => void;
  moveFrames: (items: SceneItem[], merge: boolean) => void;
  swap: (item: SceneItem) => void;
  editingText: (item: SceneItem) => void;
  onPoint?: (point: [number, number] | null) => void;
}

// One input implementation for the editor and the GM's transparent map
// surface. Only the editor passes layout and authoring actions.
export function useSceneGestures(
  {
    scene,
    navigation,
    selected,
    select,
    sources,
    update,
    onMoving,
  }: CanvasProps,
  interacting: boolean,
  editor?: EditorActions & {
    backgrounds: { item: SceneItem }[];
    selectedVideo?: {
      video: {
        rect: SceneItem["rect"];
        locked?: boolean;
        frameLocked?: boolean;
      };
    };
  },
) {
  const {
    group = [],
    videoEditing,
    selectedVideo,
    onPoint,
    backgrounds = [],
  } = editor ?? {};
  const [guides, setGuides] = useState<Guides>({});
  const gesture = useRef<Gesture | null>(null);
  const moving = useRef(onMoving);
  useLayoutEffect(() => {
    moving.current = onMoving;
  }, [onMoving]);
  const dragged = useRef(false);
  const pressedMark = useRef<{ key: string; annotations: Annotations } | null>(
    null,
  );
  const canvas = useRef<HTMLDivElement>(null);

  const candidate = interacting
    ? scene.items.find(
        (item) =>
          item.id === selected &&
          !item.hidden &&
          (editor ? hasCamera(item) : item.kind === "map") &&
          !item.locked,
      )
    : undefined;
  const activeLayer = candidate && describe(candidate, sources);
  const activeMap = activeLayer?.warning ? undefined : candidate;
  const wheelTarget = useMapWheel(
    scene,
    activeMap,
    activeLayer?.source?.aspect,
    (next, merge) => {
      if (!gesture.current) update(next, merge);
    },
  );
  const campaignId = useCampaignStore((s) => s.campaign?.id);

  const cancelDrag = useCallback((pointer?: number) => {
    const g = gesture.current;
    if (!g || (pointer !== undefined && g.pointer !== pointer)) return;
    if (g.frame !== undefined) cancelAnimationFrame(g.frame);
    gesture.current = null;
    if (g.mode === "pan") moving.current(false);
    setGuides({});
  }, []);
  useLayoutEffect(
    () => () => {
      cancelDrag();
      pressedMark.current = null;
    },
    [cancelDrag, interacting],
  );
  useLayoutEffect(() => {
    const g = gesture.current;
    if (!g) return;
    // Only carry a gesture across our own edits. Undo, a lock, navigation
    // or a different layer selection must retire any queued pointer sample.
    if ((!editor && !interacting) || selected !== g.item.id)
      return cancelDrag();
    if (g.scene === scene) return;
    const rebased =
      !editor && scene.items.find((item) => item.id === g.latest.id);
    const ownEdit =
      g.scene.id === scene.id &&
      (!editor || g.scene.revision === scene.revision) &&
      ((rebased &&
        g.mode === "pan" &&
        !rebased.locked &&
        !rebased.hidden &&
        rebased.sourceId === g.latest.sourceId &&
        rebased.fit === g.latest.fit &&
        rebased.rect.every((n, i) => n === g.latest.rect[i]) &&
        rebased.view === g.latest.view) ||
        (!g.scene.items.includes(g.latest) && scene.items.includes(g.latest)) ||
        (selectedVideo?.video.rect === g.latest.rect &&
          !selectedVideo.video.locked &&
          !selectedVideo.video.frameLocked &&
          videoEditing));
    if (!ownEdit) return cancelDrag();
    g.scene = scene;
  }, [
    cancelDrag,
    scene,
    selected,
    selectedVideo,
    videoEditing,
    interacting,
    editor,
  ]);

  function point(event: PointerEvent<HTMLDivElement>) {
    if (!onPoint || !event.isPrimary) return;
    const g = gesture.current;
    const bounds =
      g?.pointer === event.pointerId
        ? g.canvasBounds
        : event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    // Pointer capture continues outside the canvas. Never clamp to the edge
    // or send viewport coordinates from the GM's surrounding controls.
    onPoint(x >= 0 && x <= 1 && y >= 0 && y <= 1 ? [x, y] : null);
  }

  function begin(
    event: PointerEvent<HTMLButtonElement>,
    item: SceneItem,
    navigable: boolean,
    source?: Source,
  ) {
    if (!event.isPrimary || event.button !== 0 || (!editor && !navigable))
      return;
    cancelDrag();
    dragged.current = false;
    pressedMark.current = null;
    if (!navigable && (event.shiftKey || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      dragged.current = true;
      editor?.toggle(item.id);
      return;
    }
    select(item.id);
    if (item.locked || (!navigable && item.frameLocked)) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const resize =
      event.target instanceof Element && event.target.closest("[data-resize]");
    const mode = navigable ? "pan" : resize ? "resize" : "move";
    // Capture retargets click to the frame. Remember the actual pressed SVG
    // shape before capture takes effect, but never follow it after a drag.
    if (
      mode === "pan" &&
      item.kind === "map" &&
      campaignId &&
      source &&
      anyDetails(item.annotations) &&
      event.target instanceof Element
    ) {
      const key = event.target
        .closest("[data-map-mark]")
        ?.getAttribute("data-map-mark");
      const layer =
        key &&
        peekMap(
          navigation.reader,
          layerKey(campaignId, "map", source),
          item.annotations,
        );
      if (key && layer && "annotations" in layer && layer.annotations)
        pressedMark.current = { key, annotations: layer.annotations };
    }
    const canvasBounds = canvas.current!.getBoundingClientRect();
    gesture.current = {
      // Snap a video to its neighbours without writing background frames
      // into the foreground item list during a group drag.
      original: backgrounds.some((layer) => layer.item === item)
        ? [...scene.items, ...backgrounds.map((layer) => layer.item)]
        : scene.items,
      group: group.includes(item.id) ? group : [item.id],
      item,
      latest: item,
      scene,
      pointer: event.pointerId,
      mode,
      x: event.clientX,
      y: event.clientY,
      bounds:
        mode === "pan"
          ? event.currentTarget.getBoundingClientRect()
          : canvasBounds,
      canvasBounds,
      dx: 0,
      dy: 0,
      aspect:
        mode === "pan"
          ? mapAspect(event.currentTarget, source?.aspect)
          : undefined,
    };
  }

  function applyDrag(g: Gesture) {
    const { dx, dy } = g;
    const started = g.latest !== g.item;
    if (
      !started &&
      (editor
        ? Math.abs(dx) + Math.abs(dy) < 0.004
        : Math.abs(dx * g.bounds.width) + Math.abs(dy * g.bounds.height) < 1)
    )
      return;
    dragged.current = true;
    if (g.mode !== "pan") {
      if (!editor) return;
      const result = dragFrames(g, editor.snap);
      if (!result) return;
      if (gesture.current === g) setGuides(result.guides);
      if (!result.changed) return;
      g.latest = result.active;
      if (g.group.length > 1) editor.moveFrames(result.items, started);
      else update(result.active, started);
      return;
    }
    const frame = frameSize(g.scene.canvas, g.item.rect);
    const next = move(
      g.item,
      g.mode,
      dx,
      dy,
      frame.width / frame.height,
      g.aspect,
      g.latest,
    );
    if (!next) return;
    g.latest = next;
    if (gesture.current === g && !started) moving.current(true);
    update(next, started);
  }

  function drag(event: PointerEvent<HTMLButtonElement>, finish = false) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointer) return;
    g.dx = (event.clientX - g.x) / g.bounds.width;
    g.dy = (event.clientY - g.y) / g.bounds.height;
    if (finish) {
      cancelDrag();
      applyDrag(g);
    } else if (!editor) {
      // Now Playing has no snapping or undo work. Don't add a frame of
      // latency between pointer input and moving the local camera.
      applyDrag(g);
    } else if (g.frame === undefined) {
      // Keep the newest sample only. Bounds were measured at pointerdown.
      g.frame = requestAnimationFrame(() => {
        g.frame = undefined;
        if (gesture.current === g) applyDrag(g);
      });
    }
  }

  function button(
    item: SceneItem,
    source: Source | undefined,
    navigable: boolean,
    included: boolean,
    video = false,
  ): ButtonHTMLAttributes<HTMLButtonElement> {
    const choose = !item.locked && placeholderAction(item);
    const frame = frameSize(scene.canvas, item.rect);
    return {
      onPointerDown: (event) => begin(event, item, navigable, source),
      onPointerMove: drag,
      onPointerUp: (event) => drag(event, true),
      onPointerCancel: (event) => {
        pressedMark.current = null;
        cancelDrag(event.pointerId);
      },
      onLostPointerCapture: (event) => cancelDrag(event.pointerId),
      onFocus: () => select(item.id),
      onClick: (event) => {
        if (
          navigable &&
          item.kind === "map" &&
          !dragged.current &&
          event.detail > 0
        ) {
          const mark = pressedMark.current;
          navigation.select(
            mark && mark.annotations === navigation.annotations
              ? mark.key
              : undefined,
          );
        }
        if (choose && (event.detail === 0 || !dragged.current))
          editor?.swap(item);
      },
      onDoubleClick: (event) => {
        if (video || item.locked || choose || dragged.current) return;
        if (item.kind === "text") return editor?.editingText(item);
        if (!navigable) return editor?.swap(item);
        if (item.kind === "map" && pressedMark.current) {
          // A file refresh can assign this index to a different link.
          const pressed = pressedMark.current;
          if (pressed.annotations !== navigation.annotations) return;
          const mark = navigation.marks.find((m) => m.key === pressed.key);
          if (mark) navigation.open(mark);
          return;
        }
        const next = zoomAtPointer(
          item,
          (item.view?.zoom ?? 1) * (event.shiftKey ? 0.5 : 2),
          event.currentTarget,
          event,
          source?.aspect,
          frame,
        );
        if (next !== item) update(next);
      },
      onKeyDown: (event) => {
        if (
          navigable &&
          !event.ctrlKey &&
          !event.metaKey &&
          ["+", "=", "-"].includes(event.key)
        ) {
          event.preventDefault();
          cancelDrag();
          const next = zoomMap(
            item,
            (item.view?.zoom ?? 1) * (event.key === "-" ? 0.8 : 1.25),
            0.5,
            0.5,
            frame.width / frame.height,
            mapAspect(event.currentTarget, source?.aspect),
          );
          if (next !== item) update(next, event.repeat);
          return;
        }
        const delta = keys[event.key];
        if (delta || event.ctrlKey || event.metaKey) cancelDrag();
        if (
          !interacting &&
          event.key === " " &&
          (event.ctrlKey || event.metaKey)
        ) {
          event.preventDefault();
          editor?.toggle(item.id);
          return;
        }
        if (!delta || item.locked || (!navigable && !movable(item))) return;
        event.preventDefault();
        const step = event.shiftKey ? 0.05 : 0.01;
        const [dx, dy] = [delta[0] * step, delta[1] * step];
        if (!navigable && group.length > 1 && included) {
          const result = arrangeSelection(
            scene.items,
            group,
            event.altKey ? "resize" : "move",
            dx,
            dy,
          );
          if (result.items.some((i, index) => i !== scene.items[index]))
            editor?.moveFrames(result.items, event.repeat);
          return;
        }
        const next = move(
          item,
          navigable ? "pan" : event.altKey ? "resize" : "move",
          dx,
          dy,
          frame.width / frame.height,
          navigable
            ? mapAspect(event.currentTarget, source?.aspect)
            : undefined,
        );
        if (next) update(next, event.repeat);
      },
    };
  }
  function zoomTo(zoom: number) {
    if (!activeMap || !wheelTarget.current) return;
    cancelDrag();
    const frame = frameSize(scene.canvas, activeMap.rect);
    const next = zoomMap(
      activeMap,
      zoom,
      0.5,
      0.5,
      frame.width / frame.height,
      mapAspect(wheelTarget.current, activeLayer?.source?.aspect),
    );
    if (next !== activeMap) update(next);
  }
  return { guides, button, canvas, wheelTarget, activeMap, point, zoomTo };
}
