import { Lock, MoveDiagonal2, Plus } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, type PointerEvent } from "react";

import { useCampaignStore } from "@/stores/campaign-store";

import { frameSize, layerKey, type Annotations } from "./editor-layers";
import type { MapNavigation } from "./use-scene-map";
import { LayerText } from "./LayerText";
import { useLayerFont } from "./layer-type";
import { SceneLayer } from "./SceneLayer";
import { SceneMapControls } from "./SceneMapControls";
import { mapAspect, useMapWheel, zoomAtPointer } from "./use-map-wheel";

import {
  describe,
  labels,
  layout,
  pan,
  placeholderAction,
  sourceType,
  transform,
  zoomMap,
  type Scene,
  type SceneItem,
  type Sources,
} from "./model";

interface Props {
  scene: Scene;
  navigation: MapNavigation;
  interacting: boolean;
  sources: Sources;
  selected?: string;
  select: (id?: string) => void;
  update: (item: SceneItem, merge?: boolean) => void;
  add: () => void;
  swap: (item: SceneItem) => void;
  drop: (x: number, y: number) => void;
  onPoint?: (point: [number, number] | null) => void;
}

interface Gesture {
  item: SceneItem;
  latest: SceneItem;
  scene: Scene;
  pointer: number;
  mode: "pan" | "move" | "resize";
  x: number;
  y: number;
  bounds: DOMRect;
  canvasBounds: DOMRect;
  dx: number;
  dy: number;
  aspect?: number;
  frame?: number;
}

const keys: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

export function SceneCanvas({
  scene,
  navigation,
  interacting,
  sources,
  selected,
  select,
  update,
  add,
  swap,
  drop,
  onPoint,
}: Props) {
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const pressedMark = useRef<{ key: string; annotations: Annotations } | null>(
    null,
  );
  const canvas = useRef<HTMLDivElement>(null);
  const visible = scene.items.filter((item) => !item.hidden);
  const activeMap = visible.find(
    (item) =>
      interacting &&
      item.id === selected &&
      item.kind === "map" &&
      !item.locked &&
      !describe(item, sources).warning,
  );
  const wheelTarget = useMapWheel(
    activeMap,
    activeMap && sources.map.find((s) => s.id === activeMap.sourceId)?.aspect,
    (next, merge) => {
      if (!gesture.current) update(next, merge);
    },
  );
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const font = useLayerFont(
    campaignId,
    visible.some(
      (s) => s.kind === "text" || s.kind === "handout" || s.annotations,
    ),
  );

  const cancelDrag = useCallback((pointer?: number) => {
    const g = gesture.current;
    if (!g || (pointer !== undefined && g.pointer !== pointer)) return;
    if (g.frame !== undefined) cancelAnimationFrame(g.frame);
    gesture.current = null;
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
    if (selected !== g.item.id) return cancelDrag();
    if (g.scene === scene) return;
    const ownEdit =
      g.scene.id === scene.id &&
      g.scene.revision === scene.revision &&
      !g.scene.items.includes(g.latest) &&
      scene.items.includes(g.latest);
    if (!ownEdit) return cancelDrag();
    g.scene = scene;
  }, [cancelDrag, scene, selected]);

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
    sourceKey?: string,
  ) {
    if (!event.isPrimary || event.button !== 0) return;
    cancelDrag();
    dragged.current = false;
    pressedMark.current = null;
    select(item.id);
    if (item.locked) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const resize =
      event.target instanceof Element && event.target.closest("[data-resize]");
    const mode = navigable ? "pan" : resize ? "resize" : "move";
    // Capture retargets click to the frame. Remember the actual pressed SVG
    // shape before capture takes effect, but never follow it after a drag.
    if (
      mode === "pan" &&
      sourceKey &&
      item.annotations &&
      event.target instanceof Element
    ) {
      const key = event.target
        .closest("[data-map-mark]")
        ?.getAttribute("data-map-mark");
      const layer = navigation.reader.peek(sourceKey);
      if (key && layer && "annotations" in layer && layer.annotations)
        pressedMark.current = { key, annotations: layer.annotations };
    }
    const canvasBounds = canvas.current!.getBoundingClientRect();
    gesture.current = {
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
          ? mapAspect(
              event.currentTarget,
              sources.map.find((s) => s.id === item.sourceId)?.aspect,
            )
          : undefined,
    };
  }

  function applyDrag(g: Gesture) {
    const { dx, dy } = g;
    const started = g.latest !== g.item;
    if (!started && Math.abs(dx) + Math.abs(dy) < 0.004) return;
    dragged.current = true;
    const next =
      g.mode === "pan"
        ? pan(g.item, dx, dy, g.bounds.width / g.bounds.height, g.aspect)
        : { ...g.item, rect: transform(g.item.rect, g.mode, dx, dy) };
    // Pointerup often repeats the last move. A clamped edge also gives
    // repeated coordinates that should not create history or live updates.
    if (
      g.mode === "pan"
        ? next.view?.center.every(
            (n, i) => n === (g.latest.view?.center[i] ?? 0.5),
          )
        : next.rect.every((n, i) => n === g.latest.rect[i])
    )
      return;
    g.latest = next;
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
    } else if (g.frame === undefined) {
      // Keep the newest sample only. Bounds were measured at pointerdown.
      g.frame = requestAnimationFrame(() => {
        g.frame = undefined;
        if (gesture.current === g) applyDrag(g);
      });
    }
  }

  return (
    <>
      <div className="relative min-h-44 flex-1 overflow-hidden bg-ink-950 [container-type:size]">
        <div
          ref={canvas}
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-sm bg-[#101218] shadow-lg ring-1 ring-ink-600"
          style={{
            aspectRatio: scene.canvas.join("/"),
            width:
              "min(100%, " + (100 * scene.canvas[0]) / scene.canvas[1] + "cqh)",
          }}
          onPointerDown={(event) => {
            point(event);
            if (event.target === event.currentTarget) select();
          }}
          onPointerMoveCapture={point}
          onPointerUpCapture={(event) =>
            event.pointerType === "touch" ? onPoint?.(null) : point(event)
          }
          onPointerLeave={() => onPoint?.(null)}
          onPointerCancel={() => onPoint?.(null)}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes(sourceType)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (!event.dataTransfer.types.includes(sourceType)) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            drop(
              (event.clientX - bounds.left) / bounds.width,
              (event.clientY - bounds.top) / bounds.height,
            );
          }}
        >
          {!visible.length && (
            <button
              type="button"
              onClick={add}
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-ink-900 text-xs text-ink-300 hover:text-ember-300"
            >
              <Plus
                className="rounded-full border border-ink-600 p-1.5"
                size={32}
              />
              {scene.items.length ? "All items hidden" : "Add the first item"}
            </button>
          )}
          {visible.map((item) => {
            const { warning, label } = describe(item, sources);
            const frame = frameSize(scene.canvas, item.rect);
            const source =
              item.kind === "text"
                ? undefined
                : sources[item.kind].find((s) => s.id === item.sourceId);
            const key =
              campaignId && source && item.kind !== "text" && !warning
                ? layerKey(campaignId, item.kind, source)
                : undefined;
            const active = selected === item.id;
            const navigable =
              interacting && item.kind === "map" && !item.locked && !warning;
            const choose = !item.locked && placeholderAction(item);
            return (
              <button
                key={item.id}
                ref={activeMap === item ? wheelTarget : undefined}
                type="button"
                disabled={interacting && !navigable}
                aria-label={choose || label}
                aria-pressed={active}
                title={
                  navigable
                    ? label + " · Drag to pan, scroll to zoom"
                    : choose || label
                }
                style={layout(item.rect)}
                className={
                  "group absolute flex touch-none select-none flex-col items-center justify-center gap-1 overflow-hidden p-1 text-xs focus-visible:outline-none disabled:pointer-events-none " +
                  (item.locked
                    ? "cursor-default "
                    : choose
                      ? "cursor-pointer "
                      : navigable
                        ? "cursor-grab active:cursor-grabbing "
                        : "cursor-move ") +
                  (warning || key ? "bg-ink-800 text-ink-200" : "")
                }
                onPointerDown={(event) => begin(event, item, navigable, key)}
                onPointerMove={drag}
                onPointerUp={(event) => drag(event, true)}
                onPointerCancel={(event) => {
                  pressedMark.current = null;
                  cancelDrag(event.pointerId);
                }}
                onLostPointerCapture={(event) => cancelDrag(event.pointerId)}
                onFocus={() => select(item.id)}
                onClick={(event) => {
                  if (navigable && !dragged.current && event.detail > 0) {
                    const mark = pressedMark.current;
                    navigation.select(
                      mark && mark.annotations === navigation.annotations
                        ? mark.key
                        : undefined,
                    );
                  }
                  if (choose && (event.detail === 0 || !dragged.current))
                    swap(item);
                }}
                onDoubleClick={(event) => {
                  if (item.locked || choose || dragged.current) return;
                  if (!navigable) return swap(item);
                  if (pressedMark.current) {
                    // A file refresh can assign this index to a different link.
                    const pressed = pressedMark.current;
                    if (pressed.annotations !== navigation.annotations) return;
                    const mark = navigation.marks.find(
                      (m) => m.key === pressed.key,
                    );
                    if (mark) navigation.open(mark);
                    return;
                  }
                  const next = zoomAtPointer(
                    item,
                    (item.view?.zoom ?? 1) * (event.shiftKey ? 0.5 : 2),
                    event.currentTarget,
                    event,
                    source?.aspect,
                  );
                  if (next !== item) update(next);
                }}
                onKeyDown={(event) => {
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
                    );
                    if (next !== item) update(next, event.repeat);
                    return;
                  }
                  const delta = keys[event.key];
                  if (delta || event.ctrlKey || event.metaKey) cancelDrag();
                  if (!delta || item.locked) return;
                  event.preventDefault();
                  const step = event.shiftKey ? 0.05 : 0.01;
                  const [dx, dy] = [delta[0] * step, delta[1] * step];
                  if (navigable) {
                    update(
                      pan(
                        item,
                        dx,
                        dy,
                        frame.width / frame.height,
                        mapAspect(event.currentTarget, source?.aspect),
                      ),
                      event.repeat,
                    );
                  } else
                    update(
                      {
                        ...item,
                        rect: transform(
                          item.rect,
                          event.altKey ? "resize" : "move",
                          dx,
                          dy,
                        ),
                      },
                      event.repeat,
                    );
                }}
              >
                {choose ? (
                  <span className="flex max-w-full items-center gap-1 rounded-md border border-ink-600 bg-ink-900 px-2 py-1 text-ember-300">
                    <Plus size={14} />
                    <span className="truncate">{choose}</span>
                  </span>
                ) : key ? (
                  <SceneLayer
                    key={key}
                    sourceKey={key}
                    reader={navigation.reader}
                    interactive={navigable}
                    selectedMark={active ? navigation.selected?.key : undefined}
                    fit={item.fit}
                    view={item.view}
                    annotations={item.annotations}
                    font={font}
                    {...frame}
                  />
                ) : item.kind === "text" && item.text && !warning ? (
                  <LayerText text={item.text} font={font} {...frame} />
                ) : (
                  <>
                    <span className="max-w-full truncate font-medium">
                      {label}
                    </span>
                    {warning && (
                      <span className="max-w-full truncate text-amber-300">
                        {warning}
                      </span>
                    )}
                  </>
                )}
                <span
                  aria-hidden
                  className={
                    "pointer-events-none absolute inset-0 ring-inset " +
                    (active
                      ? "ring-2 ring-ember-400"
                      : "ring-1 ring-white/20 group-hover:ring-white/70")
                  }
                />
                {active && !interacting && (
                  <span className="pointer-events-none absolute left-0 top-0 rounded-br-sm bg-ember-400 px-1.5 py-0.5 text-[10px] font-semibold text-ink-950">
                    {item.locked ? <Lock size={12} /> : labels[item.kind]}
                  </span>
                )}
                {active && !item.locked && !interacting && (
                  <span
                    data-resize
                    className="absolute bottom-0 right-0 cursor-nwse-resize rounded-tl-md bg-ember-400 p-1 text-ink-950"
                  >
                    <MoveDiagonal2 size={14} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <div className="@container flex min-h-8 min-w-0 shrink-0 items-center gap-1.5 py-0.5 text-[11px] text-ink-400 @max-[23rem]:min-h-12">
        {activeMap ? (
          <SceneMapControls
            item={activeMap}
            update={update}
            navigation={navigation}
          />
        ) : visible.some((item) => describe(item, sources).warning) ? (
          <span className="text-amber-300">
            Choose, relink or hide unavailable items before preview.
          </span>
        ) : interacting ? (
          "Select a map to explore."
        ) : selected ? (
          "Drag or use arrows to move. Hold Alt with arrows to resize."
        ) : (
          "Select a layer to move or resize it."
        )}
      </div>
    </>
  );
}
