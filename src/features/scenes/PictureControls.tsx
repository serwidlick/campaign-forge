import { RotateCcw } from "lucide-react";
import type { PointerEvent } from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import { type createLayerReader, useLayer } from "./editor-layers";
import { ImageFit } from "./FrameAppearance";
import { InspectorSection } from "./InspectorSection";
import { LayerZoom } from "./LayerZoom";
import { layout, type Scene, type SceneItem, type Source } from "./model";
import { pictureView, visibleArea } from "./picture-focus";
import { choice } from "./scene-style";

const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function PictureControls({
  item,
  canvas,
  reader,
  source,
  change,
  endBurst,
}: {
  item: SceneItem;
  canvas: Scene["canvas"];
  reader: ReturnType<typeof createLayerReader>;
  source?: Source;
  change: (patch: Partial<SceneItem>, merge?: boolean | string) => void;
  endBurst?: () => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  // Share the canvas projection. Never fetch a hidden or private source.
  const { layer } = useLayer(
    reader,
    campaign,
    item.kind === "portrait" ? "portrait" : "image",
    item.hidden ? undefined : source,
  );
  const picture = layer && "src" in layer ? layer : undefined;
  const zoom = item.view?.zoom ?? 1;
  const area = picture && visibleArea(canvas, item, picture, zoom);
  const [x, y] = pictureView(item.view?.center ?? [0.5, 0.5], zoom, area)
    ?.center ?? [0.5, 0.5];
  const cropped = area && (area.width < 1 || area.height < 1);
  function reframe(fit: SceneItem["fit"], nextZoom: number) {
    const next =
      picture &&
      visibleArea(canvas, { fit, rect: item.rect }, picture, nextZoom);
    change(
      { fit, view: pictureView([x, y], nextZoom, next) },
      fit === item.fit ? "zoom-" + item.id : false,
    );
  }
  function focus(cx: number, cy: number) {
    const view = pictureView([cx, cy], zoom, area);
    if (x === (view?.center[0] ?? 0.5) && y === (view?.center[1] ?? 0.5))
      return;
    change({ view }, "focus-" + item.id);
  }
  function point(event: PointerEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    focus(
      (event.clientX - box.left) / box.width,
      (event.clientY - box.top) / box.height,
    );
  }

  return (
    <>
      <ImageFit
        value={item.fit}
        onChange={(fit) => {
          if (fit !== item.fit) reframe(fit, zoom);
        }}
      />
      <InspectorSection label="Picture focus" value={zoom.toFixed(1) + "×"}>
        <LayerZoom
          zoom={zoom}
          change={(next) => reframe(item.fit, next)}
          endBurst={endBurst}
        />
        {picture && area && (
          <div className="grid h-28 place-items-center rounded-md bg-ink-950">
            <button
              type="button"
              aria-label="Picture focus"
              title="Click, drag or use the arrow keys to focus. Enter centres the picture."
              disabled={!cropped || item.locked}
              className="relative cursor-crosshair touch-none overflow-hidden rounded-sm focus-visible:outline-2 focus-visible:outline-ember-400 disabled:cursor-default"
              style={{
                width:
                  "min(100%, " + (7 * picture.width) / picture.height + "rem)",
                aspectRatio: picture.width / picture.height,
              }}
              onPointerDown={(event) => {
                if (
                  !event.isPrimary ||
                  event.button !== 0 ||
                  event.currentTarget.disabled
                )
                  return;
                event.currentTarget.setPointerCapture(event.pointerId);
                point(event);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  point(event);
              }}
              onLostPointerCapture={endBurst}
              onBlur={endBurst}
              onClick={(event) => {
                if (event.detail === 0) focus(0.5, 0.5);
              }}
              onKeyDown={(event) => {
                const delta = arrows[event.key];
                if (!delta) return;
                event.preventDefault();
                const step = event.shiftKey ? 0.05 : 0.01;
                focus(x + delta[0] * step, y + delta[1] * step);
              }}
            >
              <img
                draggable={false}
                src={picture.src}
                alt=""
                className="pointer-events-none absolute inset-0 size-full"
              />
              {cropped && (
                <span
                  className="pointer-events-none absolute grid place-items-center shadow-[0_0_0_16rem_rgb(0_0_0/60%)] ring-2 ring-ember-400 ring-inset"
                  style={layout([
                    x - area.width / 2,
                    y - area.height / 2,
                    area.width,
                    area.height,
                  ])}
                >
                  <span className="size-1.5 rounded-full bg-white ring-1 ring-black/70" />
                </span>
              )}
            </button>
          </div>
        )}
        <div className="flex items-center justify-between gap-1">
          <span className="text-[11px] text-ink-300">
            {picture &&
              (cropped
                ? "Drag here or use Interact on the canvas"
                : "Zoom in to focus")}
          </span>
          <button
            className={choice}
            type="button"
            aria-label="Reset view"
            disabled={!item.view && item.fit === "contain"}
            onClick={() => change({ fit: "contain", view: null })}
          >
            <RotateCcw size={13} /> Reset
          </button>
        </div>
      </InspectorSection>
    </>
  );
}
