import { ArrowLeft, Maximize, Minus, Plus } from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useStore } from "zustand";
import { frameSize } from "@/features/scenes/editor-layers";
import { keys, move } from "@/features/scenes/gestures";
import { useLayerFont } from "@/features/scenes/layer-type";
import { layout, zoomMap, type SceneItem } from "@/features/scenes/model";
import { SceneLayer } from "@/features/scenes/SceneLayer";
import { SceneScreens } from "@/features/scenes/screen-context";
import { sceneThumbnails } from "@/features/scenes/thumbnail-queue";
import { mapAspect, useMapWheel } from "@/features/scenes/use-map-wheel";
import { sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { squareButton, toolButton } from "./NowPlayingParts";
import { useLiveMap, type LiveMap } from "./use-live-map";
import { useLivePicture } from "./use-live-picture";
import type { Controller } from "./use-playback";

/** The saved scene's half-size library thumbnail, while it is current. */
function useSavedThumbnail(
  controller: Controller,
  sceneId: string,
  revision?: string | null,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const key = [campaignId, sceneId, revision].join("\n");
  const [image, setImage] = useState<{ key: string; data: string }>();
  useEffect(() => {
    if (!campaignId || !sceneId || !revision) return;
    return sceneThumbnails({
      idle: () => {
        const screen = controller.state.getState();
        return !screen.busy && !screen.liveEdit && !document.hidden;
      },
      read: () =>
        sceneCommand<{ data: string }>({
          action: "thumbnail",
          // Half size rather than the library row's eighth, as it is shown large.
          size: "preview",
          id: sceneId,
          campaignId,
          revision,
        }).then((r) => r.data),
      ready: (data) => setImage({ key, data }),
    });
  }, [controller, campaignId, sceneId, revision, key]);
  return image?.key === key ? image.data : undefined;
}

const sameView = (a?: SceneItem, b?: SceneItem) =>
  !!a &&
  !!b &&
  a.sourceId === b.sourceId &&
  a.fit === b.fit &&
  JSON.stringify(a.view ?? null) === JSON.stringify(b.view ?? null);

type Drag = {
  pointer: number;
  x: number;
  y: number;
  item: SceneItem;
  latest: SceneItem;
  bounds: DOMRect;
  aspect?: number;
  dragged: boolean;
  mark?: string;
};

/** The map, drawn over the players' picture where it sits on screen. Its
 * marks come from the host's public layer, so only public places can be
 * chosen. Once the screens repaint it fades and the host's picture shows. */
function MapFrame({
  map,
  item,
  shown,
  disabled,
  moved,
}: {
  map: LiveMap;
  item: SceneItem;
  /** The host's picture already shows this view. */
  shown: boolean;
  disabled: boolean;
  moved: () => void;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const { navigation, source, scene } = map;
  const font = useLayerFont(campaignId, true);
  const drag = useRef<Drag | null>(null);
  const update = (next: SceneItem) => {
    moved();
    void map.change(next);
  };
  const wheel = useMapWheel(
    scene!,
    disabled ? undefined : item,
    source?.aspect,
    update,
  );
  if (!campaignId || !source || !scene) return null;
  const frame = frameSize(scene.canvas, item.rect);
  const selected = navigation.selected?.key;

  function down(event: PointerEvent<HTMLButtonElement>) {
    if (disabled || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const mark =
      event.target instanceof Element
        ? (event.target
            .closest("[data-map-mark]")
            ?.getAttribute("data-map-mark") ?? undefined)
        : undefined;
    drag.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      item,
      latest: item,
      bounds: event.currentTarget.getBoundingClientRect(),
      aspect: mapAspect(event.currentTarget, source?.aspect),
      dragged: false,
      mark,
    };
  }
  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    const g = drag.current;
    if (!g || g.pointer !== event.pointerId || !g.bounds.width) return;
    const dx = (event.clientX - g.x) / g.bounds.width;
    const dy = (event.clientY - g.y) / g.bounds.height;
    if (!g.dragged && Math.abs(dx) + Math.abs(dy) < 0.01) return;
    const next = move(
      g.item,
      "pan",
      dx,
      dy,
      g.bounds.width / g.bounds.height,
      g.aspect,
      g.latest,
    );
    if (!next) return;
    const continuing = g.dragged;
    g.dragged = true;
    g.latest = next;
    if (!continuing) {
      moved();
      map.setMoving(true);
    }
    void map.change(next, continuing);
  }
  function up(event: PointerEvent<HTMLButtonElement>, cancel = false) {
    const g = drag.current;
    if (!g || g.pointer !== event.pointerId) return;
    drag.current = null;
    if (g.dragged) map.setMoving(false);
    else if (!cancel) navigation.select(g.mark);
  }
  function key(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    let next: SceneItem | undefined;
    if (["+", "=", "-"].includes(event.key))
      next = zoomMap(
        item,
        (item.view?.zoom ?? 1) * (event.key === "-" ? 0.8 : 1.25),
      );
    else if (keys[event.key]) {
      const [x, y] = keys[event.key]!;
      const step = event.shiftKey ? 0.15 : 0.05;
      next = move(
        item,
        "pan",
        x * step,
        y * step,
        frame.width / frame.height,
        mapAspect(event.currentTarget, source?.aspect),
      );
    } else return;
    event.preventDefault();
    if (next && next !== item) update(next);
  }

  return (
    <button
      ref={wheel}
      type="button"
      aria-label={"Map · " + source.name}
      aria-description="Drag or use the arrow keys to move the map for players, + and - to zoom. Choose a place to go there."
      disabled={disabled}
      style={layout(item.rect)}
      className={
        "absolute touch-none select-none overflow-hidden focus-visible:outline-2 focus-visible:outline-ember-400 disabled:cursor-default " +
        (disabled ? "" : "cursor-grab active:cursor-grabbing")
      }
      onPointerDown={down}
      onPointerMove={pointerMove}
      onPointerUp={(event) => up(event)}
      onPointerCancel={(event) => up(event, true)}
      onLostPointerCapture={(event) => up(event, true)}
      onDoubleClick={() => {
        const mark = navigation.marks.find((m) => m.key === selected);
        if (mark && !disabled) {
          moved();
          navigation.open(mark);
        }
      }}
      onKeyDown={key}
    >
      <span
        className={
          "absolute inset-0 transition-opacity duration-150 " +
          (shown && !selected ? "opacity-0" : "opacity-100")
        }
      >
        <SceneLayer
          campaignId={campaignId}
          kind="map"
          source={source}
          reader={navigation.reader}
          interactive={!disabled}
          selectedMark={selected}
          fit={item.fit}
          view={item.view}
          annotations={item.annotations}
          font={font}
          {...frame}
        />
      </span>
    </button>
  );
}

/** Zoom, Fit, Back and the chosen place, on the preview's corner. */
function MapTools({
  map,
  item,
  disabled,
  moved,
}: {
  map: LiveMap;
  item: SceneItem;
  disabled: boolean;
  moved: () => void;
}) {
  const { navigation } = map;
  const zoom = item.view?.zoom ?? 1;
  const update = (next: SceneItem) => {
    if (next === item) return;
    moved();
    void map.change(next);
  };
  const { selected, parent } = navigation;
  return (
    <div
      role="group"
      aria-label="Map on screen"
      className="absolute bottom-2 right-2 flex max-w-[calc(100%-1rem)] flex-wrap items-center justify-end gap-1 rounded-lg bg-ink-950/85 p-1 text-xs text-ink-200"
    >
      {parent && (
        <button
          type="button"
          className={toolButton + " max-w-40"}
          disabled={disabled}
          aria-label={"Back to " + parent}
          onClick={() => {
            moved();
            navigation.back();
          }}
        >
          <ArrowLeft size={13} />
          <span className="truncate">{parent}</span>
        </button>
      )}
      {selected && (
        <button
          type="button"
          className={toolButton + " max-w-48"}
          disabled={disabled}
          onClick={() => {
            moved();
            navigation.open(selected);
          }}
        >
          <span className="truncate">
            {selected.action} · {selected.label}
          </span>
        </button>
      )}
      <button
        type="button"
        className={squareButton}
        aria-label="Zoom out the map"
        disabled={disabled || zoom <= 1}
        onClick={() => update(zoomMap(item, zoom / 1.25))}
      >
        <Minus size={14} />
      </button>
      <span className="w-9 text-center tabular-nums">{zoom.toFixed(1)}×</span>
      <button
        type="button"
        className={squareButton}
        aria-label="Zoom in the map"
        disabled={disabled || zoom >= 8}
        onClick={() => update(zoomMap(item, zoom * 1.25))}
      >
        <Plus size={14} />
      </button>
      <button
        type="button"
        className={squareButton}
        aria-label="Fit the map"
        title="Fit"
        disabled={disabled || (!item.view && item.fit === "contain")}
        onClick={() => update({ ...item, view: null, fit: "contain" })}
      >
        <Maximize size={14} />
      </button>
    </div>
  );
}

/**
 * The picture on the screens playing the dialog's scene. It starts as the
 * saved scene's thumbnail, then shows what the players see now, read back
 * from the host. A map on it can be moved and followed straight away on
 * those screens, through Edit live; anything else is a picture only.
 */
export function ScenePreview({
  controller,
  sceneId,
  revision,
  name,
  targets,
  openInScenes,
}: {
  controller: Controller;
  sceneId: string;
  revision?: string | null;
  name: string;
  /** The screens playing this scene. */
  targets?: number[];
  /** Opens the saved scene privately, without starting a live edit. */
  openInScenes?: () => void;
}) {
  const offline = !!useContext(SceneScreens)?.offline;
  const status = useStore(controller.state, (s) => s.status);
  const preserved = useStore(controller.state, (s) => s.preserved);
  const thumbnail = useSavedThumbnail(controller, sceneId, revision);
  const [busy, setBusy] = useState(false);
  const live = useLivePicture(controller, status, targets, busy);
  // A picture of the previous scene is never shown for this one.
  const picture =
    live.picture && (live.current || live.picture.scene.id === sceneId)
      ? live.picture
      : undefined;
  const map = useLiveMap({
    controller,
    targets,
    base: picture?.scene,
    offline,
  });
  const paused = map.moving || map.starting;
  if (paused !== busy) setBusy(paused);
  const [hint, setHint] = useState(true);
  const moved = () => setHint(false);
  const item = map.item;
  const shown =
    sameView(
      item,
      picture?.scene.items.find((i) => i.id === item?.id),
    ) && live.current;
  const disabled = map.foreign || offline || !targets?.length;
  const canvas = map.scene?.canvas ?? picture?.scene.canvas;
  const image = picture?.data ?? thumbnail;
  const screens = (status?.screens ?? []).filter((s) =>
    targets?.includes(s.target),
  );
  const unsaved = screens.some(
    (s) => s.variant && !preserved.includes(s.variant),
  );
  const img = image && (
    <img
      className={
        "absolute inset-0 size-full " + (canvas ? "" : "object-contain")
      }
      alt={"Preview of " + name}
      data-source={picture ? "live" : "saved"}
      draggable={false}
      src={"data:image/png;base64," + image}
    />
  );
  const open = openInScenes && (
    <button
      type="button"
      title="Open the saved scene privately"
      className="shrink-0 rounded text-ink-200 underline-offset-2 hover:text-ink-100 hover:underline"
      onClick={openInScenes}
    >
      Open in Scenes
    </button>
  );
  return (
    <div className="flex flex-1 flex-col gap-1.5">
      {/* The frame keeps its place without a preview, so the controls never jump. */}
      <div
        className="relative flex aspect-video min-h-40 flex-1 items-center justify-center overflow-hidden rounded-lg border border-ink-700 bg-ink-900 @min-[46rem]/now:aspect-auto"
        style={{ containerType: "size" }}
      >
        {canvas ? (
          <div
            className="relative"
            style={{
              aspectRatio: canvas[0] + " / " + canvas[1],
              width: `min(100cqw, 100cqh * ${canvas[0] / canvas[1]})`,
            }}
          >
            {img ?? (
              <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-ink-400">
                {name}
              </span>
            )}
            {item && (
              <MapFrame
                map={map}
                item={item}
                shown={shown}
                disabled={disabled}
                moved={moved}
              />
            )}
          </div>
        ) : (
          (img ?? <span className="px-4 text-center text-ink-400">{name}</span>)
        )}
        {item && !map.foreign && (
          <MapTools map={map} item={item} disabled={disabled} moved={moved} />
        )}
      </div>
      {item && map.foreign ? (
        <p className="flex flex-wrap items-center gap-x-3 text-xs text-ink-300">
          <span>Editing live in Scenes · the map here is view-only.</span>
          {open}
        </p>
      ) : (
        item &&
        hint &&
        !unsaved &&
        !map.problem && (
          <p className="text-xs text-ink-400">
            Drag to move the map for players
          </p>
        )
      )}
      {map.problem && (
        <p role="alert" className="text-xs text-amber-200">
          {map.problem}
        </p>
      )}
      {unsaved && !map.foreign && (
        <p className="flex flex-wrap items-center gap-x-3 text-xs text-ink-300">
          <span>
            Players see {item ? "a moved map" : "a live copy"} · not saved as a
            scene
          </span>
          {open ?? <span>Use Manage screens to save this live copy.</span>}
        </p>
      )}
    </div>
  );
}
