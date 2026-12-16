import { Lock, MoveDiagonal2, Plus } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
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
import { emptySlot } from "./placement";
import { FrameBorder } from "./FrameAppearance";
import { LayerText } from "./LayerText";
import { useLayerFont } from "./layer-type";
import { SceneLayer } from "./SceneLayer";
import { VideoPoster } from "./MediaPreview";
import { channelLabel } from "./channel-label";
import { backgroundFrame, trackCut } from "./media-model";
import { SceneMapControls } from "./SceneMapControls";
import { mapAspect, useMapWheel, zoomAtPointer } from "./use-map-wheel";

import {
  describe,
  labels,
  layout,
  placeholderAction,
  sourceType,
  visibleVideos,
  zoomMap,
  type Scene,
  type Library,
  type SceneItem,
  type Source,
  type Sources,
} from "./model";

interface CanvasProps {
  scene: Scene;
  navigation: MapNavigation;
  sources: Sources;
  selected?: string;
  select: (id?: string) => void;
  update: (item: SceneItem, merge?: boolean) => void;
  onMoving: (active: boolean) => void;
}

interface EditorProps extends CanvasProps {
  monitor?: never;
  library: Library;
  player: RefObject<HTMLVideoElement | null>;
  videoEditing: boolean;
  interacting: boolean;
  group: string[];
  toggle: (id: string) => void;
  moveFrames: (items: SceneItem[], merge: boolean) => void;
  snap: boolean;
  zoom: number;
  compact: boolean;
  add: () => void;
  swap: (item: SceneItem) => void;
  editingText: (item: SceneItem) => void;
  dragging?: keyof Sources;
  drop: (x: number, y: number) => void;
  marks?: ReactNode;
  /** The GM notes toggle, first in the row under the canvas. */
  notes?: ReactNode;
  onPoint?: (point: [number, number] | null) => void;
}

// Now playing gets the editor's Interact canvas without any authoring
// callbacks. Its host frame provides moving video and an exact fallback.
interface MonitorProps extends CanvasProps {
  monitor: {
    frame: ReactNode;
    disabled: boolean;
    frameOnly: boolean;
    viewOnlyHint?: string;
  };
  interacting: true;
}

export function SceneCanvas(props: EditorProps | MonitorProps) {
  const {
    scene,
    navigation,
    interacting,
    sources,
    selected,
    select,
    update,
    onMoving,
    monitor,
  } = props;
  const editor = props.monitor ? undefined : props;
  const {
    group = [],
    zoom = 1,
    onPoint,
    videoEditing,
    compact,
    notes,
    marks,
    dragging,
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
  const backgrounds = (monitor ? [] : visibleVideos(scene)).map((video) => {
    const item = backgroundFrame(video, video.video);
    if (!videoEditing) item.locked = true;
    return {
      item,
      video,
      label: channelLabel(scene, video),
      warning:
        editor && videoEditing && !trackCut(video, editor.library)
          ? "Check video in Media"
          : null,
      source: undefined,
    };
  });
  const visible = [
    ...backgrounds,
    ...scene.items
      .filter((item) => !item.hidden)
      .map((item) => ({ item, video: undefined, ...describe(item, sources) })),
  ];
  const selectedVideo = backgrounds.find(
    ({ item }) => item.id === selected,
  )?.video;
  const activeLayer = visible.find(
    ({ item, warning }) =>
      interacting &&
      !monitor?.disabled &&
      item.id === selected &&
      item.kind === "map" &&
      !item.locked &&
      !warning,
  );
  const activeMap = activeLayer?.item;
  const wheelTarget = useMapWheel(
    scene,
    activeMap,
    activeLayer?.source?.aspect,
    (next, merge) => {
      if (!gesture.current) update(next, merge);
    },
  );
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const font = useLayerFont(
    campaignId,
    visible.some(
      ({ item: s }) =>
        s.kind === "text" ||
        s.kind === "handout" ||
        s.kind === "initiative" ||
        anyDetails(s.annotations),
    ),
  );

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
    if (monitor?.disabled || selected !== g.item.id) return cancelDrag();
    if (g.scene === scene) return;
    const rebased =
      monitor && scene.items.find((item) => item.id === g.latest.id);
    const ownEdit =
      g.scene.id === scene.id &&
      (monitor || g.scene.revision === scene.revision) &&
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
          videoEditing));
    if (!ownEdit) return cancelDrag();
    g.scene = scene;
  }, [cancelDrag, scene, selected, selectedVideo, videoEditing, monitor]);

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
    if (!event.isPrimary || event.button !== 0 || (monitor && !navigable))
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
    if (!started && Math.abs(dx) + Math.abs(dy) < 0.004) return;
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
    const next = move(
      g.item,
      g.mode,
      dx,
      dy,
      g.bounds.width / g.bounds.height,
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
      <div
        className={
          "relative flex-1 overflow-auto overscroll-contain bg-ink-950 [container-type:size] " +
          (monitor ? "min-h-40" : "min-h-0")
        }
      >
        <div
          ref={canvas}
          data-scene-canvas={monitor ? undefined : true}
          data-playing-canvas={monitor ? true : undefined}
          data-frame-only={monitor?.frameOnly || undefined}
          className="relative overflow-hidden rounded-sm bg-[#101218] shadow-lg ring-1 ring-ink-600"
          style={{
            height:
              "min(" +
              100 * zoom +
              "cqh, " +
              (100 * zoom * scene.canvas[1]) / scene.canvas[0] +
              "cqw)",
            width:
              "min(" +
              zoom * 100 +
              "cqw, " +
              (100 * zoom * scene.canvas[0]) / scene.canvas[1] +
              "cqh)",
            left:
              "max(0px, 50cqw - min(" +
              50 * zoom +
              "cqw, " +
              (50 * zoom * scene.canvas[0]) / scene.canvas[1] +
              "cqh))",
            top:
              "max(0px, 50cqh - min(" +
              50 * zoom +
              "cqh, " +
              (50 * zoom * scene.canvas[1]) / scene.canvas[0] +
              "cqw))",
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
            if (editor && event.dataTransfer.types.includes(sourceType)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (!editor || !event.dataTransfer.types.includes(sourceType))
              return;
            const bounds = event.currentTarget.getBoundingClientRect();
            editor.drop(
              (event.clientX - bounds.left) / bounds.width,
              (event.clientY - bounds.top) / bounds.height,
            );
          }}
        >
          {monitor?.frame}
          {editor && !visible.length && (
            <button
              type="button"
              onClick={editor.add}
              className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-ink-900 text-xs text-ink-300 hover:text-ember-300"
            >
              <Plus
                className="rounded-full border border-ink-600 p-1.5"
                size={32}
              />
              {scene.items.length || scene.tracks?.some((t) => t.video)
                ? "All items hidden"
                : "Add the first item"}
            </button>
          )}
          {visible.map(({ item, warning, label, source, video }) => {
            const frame = frameSize(scene.canvas, item.rect);
            const active = selected === item.id;
            const included =
              active || (!interacting && group.includes(item.id));
            const navigable =
              interacting &&
              !monitor?.disabled &&
              item.kind === "map" &&
              !item.locked &&
              !warning;
            const choose = !item.locked && placeholderAction(item);
            return (
              <button
                key={item.id}
                ref={activeMap === item ? wheelTarget : undefined}
                type="button"
                disabled={
                  (interacting && !navigable) || (!!video && !videoEditing)
                }
                aria-label={
                  monitor && item.kind === "map"
                    ? "Map · " + label
                    : choose || label
                }
                data-playing-layer={monitor ? item.id : undefined}
                data-layer-pending={monitor && warning ? true : undefined}
                aria-pressed={included}
                title={
                  navigable
                    ? label + " · Drag to pan, scroll to zoom"
                    : choose || label
                }
                style={layout(item.rect)}
                className={
                  "group absolute flex touch-none select-none flex-col items-center justify-center gap-1 overflow-hidden p-1 text-xs text-ink-200 focus-visible:outline-none disabled:pointer-events-none " +
                  (item.locked || (item.frameLocked && !navigable)
                    ? "cursor-default "
                    : choose
                      ? "cursor-pointer "
                      : navigable
                        ? "cursor-grab active:cursor-grabbing "
                        : "cursor-move ") +
                  (item.transparent ? "bg-transparent" : "bg-[#101218]")
                }
                onPointerDown={(event) => begin(event, item, navigable, source)}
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
                    editor?.swap(item);
                }}
                onDoubleClick={(event) => {
                  if (video || item.locked || choose || dragged.current) return;
                  if (item.kind === "text") return editor?.editingText(item);
                  if (!navigable) return editor?.swap(item);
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
                  if (
                    !interacting &&
                    event.key === " " &&
                    (event.ctrlKey || event.metaKey)
                  ) {
                    event.preventDefault();
                    editor?.toggle(item.id);
                    return;
                  }
                  if (!delta || item.locked || (!navigable && !movable(item)))
                    return;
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
                    if (
                      result.items.some((i, index) => i !== scene.items[index])
                    )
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
                }}
              >
                {video && editor ? (
                  <VideoPoster
                    key={video.cutId}
                    track={video}
                    library={editor.library}
                    playerRef={active ? editor.player : undefined}
                  />
                ) : choose ? (
                  <span className="flex max-w-full items-center gap-1 rounded-md border border-ink-600 bg-ink-900 px-2 py-1 text-ember-300">
                    <Plus size={14} />
                    <span className="truncate">{choose}</span>
                  </span>
                ) : campaignId && source && item.kind !== "text" && !warning ? (
                  <SceneLayer
                    campaignId={campaignId}
                    monitor={!!monitor}
                    kind={item.kind}
                    source={source}
                    reader={navigation.reader}
                    interactive={navigable}
                    gmArtwork={
                      !monitor && active && item.kind === "map"
                        ? navigation.gmView?.artwork
                        : undefined
                    }
                    selectedMark={active ? navigation.selected?.key : undefined}
                    fit={item.fit}
                    view={item.view}
                    annotations={item.annotations}
                    appearance={item.style}
                    font={font}
                    {...frame}
                  />
                ) : item.kind === "text" && item.text && !warning ? (
                  <LayerText
                    appearance={item.style}
                    text={item.text}
                    font={font}
                    {...frame}
                  />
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
                <FrameBorder style={item.style} {...frame} />
                <span
                  aria-hidden
                  className={
                    "pointer-events-none absolute inset-0 ring-inset " +
                    (dragging === item.kind && emptySlot(item)
                      ? "ring-4 ring-emerald-300 bg-emerald-400/10"
                      : included
                        ? "ring-2 ring-ember-400"
                        : "ring-1 ring-white/20 group-hover:ring-white/70")
                  }
                />
                {active && !interacting && (
                  <span className="pointer-events-none absolute left-0 top-0 flex max-w-full items-center gap-1 rounded-br-sm bg-ember-400 px-1.5 py-0.5 text-[10px] font-semibold text-ink-950">
                    {item.locked && <Lock className="shrink-0" size={12} />}
                    <span className="truncate">
                      {video
                        ? backgrounds.length > 1 || label !== video.name
                          ? label
                          : "Video"
                        : labels[item.kind]}
                    </span>
                  </span>
                )}
                {active && movable(item) && !interacting && (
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
          {marks}
          {guides.x !== undefined && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-cyan-300"
              style={{ left: guides.x * 100 + "%" }}
            />
          )}
          {guides.y !== undefined && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 h-px bg-cyan-300"
              style={{ top: guides.y * 100 + "%" }}
            />
          )}
        </div>
      </div>
      {(!monitor ||
        visible.some(({ item }) => item.kind === "map" && !item.locked)) && (
        <div
          className={
            (compact ? "@max-[56rem]:hidden " : "") +
            "@container flex min-h-8 min-w-0 shrink-0 items-center gap-3 py-0.5 text-[11px] text-ink-400 @max-[23rem]:min-h-12"
          }
        >
          {notes}
          <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-right">
            {activeMap ? (
              <SceneMapControls
                item={activeMap}
                update={update}
                navigation={navigation}
                live={!!monitor}
              />
            ) : monitor?.disabled ? (
              (monitor.viewOnlyHint ?? "Map view only.")
            ) : monitor ? (
              "Select a map to explore."
            ) : visible.some(({ warning }) => warning) ? (
              <span className="text-amber-300">
                Choose, relink or hide unavailable items before preview.
              </span>
            ) : interacting ? (
              "Select a map to explore."
            ) : group.length > 1 ? (
              group.length + " selected · Drag or use arrows to move together."
            ) : selectedVideo ? (
              "Drag to move · Alt + arrows to resize."
            ) : selected ? (
              "Drag to move · Shift-click to group · Alt + arrows to resize."
            ) : (
              "Select a layer to move or resize it."
            )}
          </div>
        </div>
      )}
    </>
  );
}
