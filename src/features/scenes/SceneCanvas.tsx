import { Lock, MoveDiagonal2, Plus } from "lucide-react";
import { useContext, type ReactNode, type RefObject } from "react";
import { SceneChecks } from "./scene-checks";
import { useCampaignStore } from "@/stores/campaign-store";

import { anyDetails } from "./map-details";
import { frameSize } from "./editor-layers";
import {
  useSceneGestures,
  type CanvasProps,
  type EditorActions,
} from "./use-scene-gestures";
import { movable } from "./arrangement";
import { emptySlot } from "./placement";
import { FrameBorder } from "./FrameAppearance";
import { LayerText } from "./LayerText";
import { CountdownPreview } from "./CountdownPreview";
import { useLayerFont } from "./layer-type";
import { SceneLayer } from "./SceneLayer";
import { VideoPoster } from "./MediaPreview";
import type { layerNames } from "./layer-names";
import { backgroundFrame, trackCut } from "./media-model";
import { SceneMapControls } from "./SceneMapControls";
import {
  describe,
  hasCamera,
  hasSource,
  isWidget,
  layout,
  placeholderAction,
  sourceType,
  videoTracks,
  type Library,
  type Sources,
} from "./model";

interface EditorProps extends CanvasProps, EditorActions {
  identities: ReturnType<typeof layerNames>;
  library: Library;
  player: RefObject<HTMLVideoElement | null>;
  interacting: boolean;
  zoom: number;
  compact: boolean;
  add: () => void;
  dragging?: keyof Sources;
  drop: (x: number, y: number) => void;
  marks?: ReactNode;
  /** The GM notes toggle, first in the row under the canvas. */
  notes?: ReactNode;
}

export function SceneCanvas(editor: EditorProps) {
  const checks = useContext(SceneChecks);
  const {
    scene,
    navigation,
    interacting,
    sources,
    selected,
    select,
    update,
    group = [],
    zoom = 1,
    onPoint,
    videoEditing,
    compact,
    notes,
    marks,
    dragging,
  } = editor;
  const videos = videoTracks(scene);
  const backgrounds = videos
    .filter((video) => !video.video.hidden)
    .map((video) => {
      const item = backgroundFrame(video, video.video);
      if (!videoEditing) item.locked = true;
      return {
        item,
        video,
        label: video.name,
        warning:
          videoEditing && !trackCut(video, editor.library)
            ? "Check video in Media"
            : null,
        source: undefined,
      };
    });
  const visible = [
    ...backgrounds,
    ...scene.items
      .filter((item) => !item.hidden)
      .sort(
        (a, b) =>
          Number(a.kind === "countdown") - Number(b.kind === "countdown"),
      )
      .map((item) => ({ item, video: undefined, ...describe(item, sources) })),
  ];
  const selectedVideo = backgrounds.find(
    ({ item }) => item.id === selected,
  )?.video;
  const { canvas, button, activeMap, point, guides, wheelTarget, zoomTo } =
    useSceneGestures(editor, interacting, {
      ...editor,
      backgrounds,
      selectedVideo,
    });
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const font = useLayerFont(
    campaignId,
    visible.some(
      ({ item: s }) =>
        isWidget(s.kind) ||
        s.kind === "text" ||
        s.kind === "handout" ||
        s.kind === "initiative" ||
        anyDetails(s.annotations),
    ),
  );

  return (
    <>
      <div className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-ink-950 [container-type:size]">
        <div
          ref={canvas}
          data-scene-canvas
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
            if (event.dataTransfer.types.includes(sourceType)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }
          }}
          onDrop={(event) => {
            event.preventDefault();
            if (!event.dataTransfer.types.includes(sourceType)) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            editor.drop(
              (event.clientX - bounds.left) / bounds.width,
              (event.clientY - bounds.top) / bounds.height,
            );
          }}
        >
          {!visible.length && (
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
            const checked = checks.layouts.find((l) => l.itemId === item.id);
            const issue = checks.issues.find((i) => i.itemId === item.id);
            const appearance =
              item.style?.align === "auto" && checked?.align
                ? { ...item.style, align: checked.align }
                : (item.style ??
                  (checked?.align
                    ? {
                        align: checked.align,
                        border: "none" as const,
                        placement: "middle" as const,
                      }
                    : undefined));
            const identity = editor.identities.get(item.id)!;
            const active = selected === item.id;
            const included =
              active || (!interacting && group.includes(item.id));
            const navigable =
              interacting &&
              !video &&
              hasCamera(item) &&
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
                  choose && identity.name === label ? choose : identity.name
                }
                aria-description={[identity.type, warning || issue?.message]
                  .filter(Boolean)
                  .join(" · ")}
                aria-pressed={included}
                title={
                  navigable
                    ? identity.title + " · Drag to pan, scroll to zoom"
                    : choose || identity.title
                }
                style={layout(item.rect)}
                className={
                  "group absolute flex touch-none select-none flex-col items-center justify-center gap-1 overflow-hidden p-1 text-xs text-ink-200 [container-type:size] focus-visible:outline-none disabled:pointer-events-none " +
                  (item.locked || (item.frameLocked && !navigable)
                    ? "cursor-default "
                    : choose
                      ? "cursor-pointer "
                      : navigable
                        ? "cursor-grab active:cursor-grabbing "
                        : "cursor-move ") +
                  (item.transparent ? "bg-transparent" : "bg-[#101218]")
                }
                {...button(item, source, navigable, included, !!video)}
              >
                {video ? (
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
                ) : item.kind === "countdown" ? (
                  <CountdownPreview item={item} {...frame} />
                ) : isWidget(item.kind) && checked?.displayText ? (
                  <LayerText
                    appearance={appearance}
                    text={checked.displayText}
                    font={font}
                    {...frame}
                  />
                ) : campaignId && source && hasSource(item.kind) && !warning ? (
                  <SceneLayer
                    campaignId={campaignId}
                    kind={item.kind}
                    compact={item.compact}
                    source={source}
                    reader={navigation.reader}
                    interactive={navigable}
                    gmArtwork={
                      active && item.kind === "map"
                        ? navigation.gmView?.artwork
                        : undefined
                    }
                    selectedMark={active ? navigation.selected?.key : undefined}
                    fit={item.fit}
                    view={item.view}
                    annotations={item.annotations}
                    appearance={appearance}
                    font={font}
                    {...frame}
                  />
                ) : item.kind === "text" && item.text && !warning ? (
                  <LayerText
                    appearance={appearance}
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
                {issue && !warning && (
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 line-clamp-2 bg-ink-950/90 p-1 text-xs text-amber-200">
                    {issue.message}
                  </span>
                )}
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
                  <span className="pointer-events-none absolute left-0 top-0 flex max-w-full items-center gap-1 rounded-br-sm bg-ember-400 px-1.5 py-0.5 text-[10px] font-semibold text-ink-950 [@container(height<4rem)]:hidden">
                    {item.locked && <Lock className="shrink-0" size={12} />}
                    <span className="truncate">{identity.title}</span>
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
      <div
        className={
          (compact ? "@max-[56rem]:hidden " : "") +
          "@container flex min-h-8 min-w-0 shrink-0 items-center gap-3 py-0.5 text-[11px] text-ink-400 @max-[23rem]:min-h-12"
        }
      >
        {notes}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-right leading-[14px]">
          {activeMap ? (
            <SceneMapControls
              item={activeMap}
              zoomTo={zoomTo}
              update={update}
              navigation={navigation}
            />
          ) : visible.some(({ warning }) => warning) ? (
            <span className="text-amber-300">
              Choose, relink or hide unavailable items before preview.
            </span>
          ) : interacting ? (
            "Select a map or picture to explore."
          ) : group.length > 1 ? (
            group.length + " selected · Drag or use arrows to move together."
          ) : selectedVideo ? (
            selectedVideo.video.locked ? (
              "Unlock the video in Layers to edit it."
            ) : selectedVideo.video.frameLocked ? (
              "Frame locked · adjust the crop in Video crop."
            ) : (
              "Drag to move · Alt + arrows to resize."
            )
          ) : selected ? (
            "Drag to move · Shift-click to group · Alt + arrows to resize."
          ) : (
            "Select a layer to move or resize it."
          )}
        </div>
      </div>
    </>
  );
}
