import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { frameSize, useLayer, viewport } from "@/features/scenes/editor-layers";
import {
  describe,
  layout,
  visibleVideos,
  type SceneItem,
  type Source,
} from "@/features/scenes/model";
import { SceneMapOverlay } from "@/features/scenes/SceneMapOverlay";
import {
  useSceneGestures,
  type CanvasProps,
} from "@/features/scenes/use-scene-gestures";
import { useCampaignStore } from "@/stores/campaign-store";
import type { DisplayBounds, DisplayPlane } from "./PlayerDisplay";

type Projection = { plane: DisplayPlane; previewing: boolean; moving: boolean };
type Pan = (item: SceneItem) => void;

// The watched PNG already contains the map. Cut just its old rectangle
// out of that foreground so the existing video shows through as we pan.
// Keep the received frame around the map, its border and higher layers.
function VideoWindow({
  fit,
  rect: [x, y, w, h],
  above,
  insetX,
  insetY,
}: {
  fit: DisplayBounds;
  rect: SceneItem["rect"];
  above: SceneItem[];
  insetX: number;
  insetY: number;
}) {
  const clip = useId();
  const left = fit.left + (x + insetX) * fit.width;
  const right = fit.left + (x + w - insetX) * fit.width;
  const top = fit.top + (y + insetY) * fit.height;
  const bottom = fit.top + (y + h - insetY) * fit.height;
  return (
    <svg width="0" height="0" style={{ position: "absolute" }}>
      <clipPath id={clip} clipPathUnits="objectBoundingBox">
        <path
          clipRule="evenodd"
          d={`M0 0H1V1H0Z M${left} ${top}H${right}V${bottom}H${left}Z`}
        />
        {above.map(({ id, rect: [a, b, c, d] }) => (
          <rect
            key={id}
            x={fit.left + a * fit.width}
            y={fit.top + b * fit.height}
            width={c * fit.width}
            height={d * fit.height}
          />
        ))}
      </clipPath>
      <style>{`#picture { clip-path: url(#${clip}) }`}</style>
    </svg>
  );
}

/** Use the same host-filtered layer for hit testing and local feedback.
 * Never request original GM artwork or put navigation data in the display. */
function MapLayer({
  scene,
  navigation,
  item,
  source,
  plane,
  previewing,
  moving,
  pan,
}: Pick<CanvasProps, "scene" | "navigation"> &
  Projection & {
    pan: RefObject<Pan | null> | null;
    item: SceneItem;
    source: Source;
  }) {
  const campaign = useCampaignStore((s) => s.campaign?.id);
  const mask = useId();
  const surface = useRef<HTMLDivElement>(null);
  const latest = useRef<SceneItem | null>(null);
  const [loaded, setLoaded] = useState<string>();
  const { layer } = useLayer(
    navigation.reader,
    campaign,
    item.kind === "battle" ? "battle" : "map",
    source,
    item.annotations,
  );
  const picture = layer && "src" in layer ? layer : undefined;
  const size = frameSize(scene.canvas, item.rect);
  const { width, height } = size;
  const view = picture && viewport(item, width, height, picture);
  const visible = previewing && !!picture && loaded === picture.src;
  // Move both artwork and labels in the input event itself. React can
  // reconcile the new viewport (including labels entering the frame) later.
  function translate(next: SceneItem) {
    const node = surface.current;
    if (!node || !view || !picture) return;
    const target = viewport(next, width, height, picture);
    const dx = (100 * (target.x - view.x)) / width;
    const dy = (100 * (target.y - view.y)) / height;
    node.style.transform = dx || dy ? `translate3d(${dx}%, ${dy}%, 0)` : "";
  }
  useImperativeHandle(pan, () => (next) => {
    if (
      !moving ||
      !visible ||
      next.id !== item.id ||
      next.sourceId !== item.sourceId
    )
      return;
    latest.current = next;
    translate(next);
  });
  // An incoming receipt can render between a pointer event and its React
  // commit. Keep the newest pointer position through that render.
  useLayoutEffect(() => {
    const target = latest.current;
    if (
      target &&
      moving &&
      visible &&
      target.sourceId === item.sourceId &&
      target.view !== item.view
    ) {
      translate(target);
    } else {
      latest.current = null;
      if (surface.current) surface.current.style.transform = "";
    }
  });
  if (!layer || !("src" in layer) || !view) return null;
  const marks = layer.annotations && {
    annotations: layer.annotations,
    view,
    ...size,
    font: "sans-serif",
  };
  const [x, y, w, h] = item.rect;
  const overlaps = (other: SceneItem) => {
    const [a, b, c, d] = other.rect;
    return !other.hidden && a < x + w && b < y + h && a + c > x && b + d > y;
  };
  const index = scene.items.indexOf(item);
  // A video has its own decoder below the flattened scene. Lower still
  // layers, in contrast, cannot be recovered from that single PNG.
  const overVideo = item.transparent && visibleVideos(scene).length > 0;
  const project =
    !layer.annotationError &&
    (!item.transparent ||
      !scene.items
        .slice(0, index)
        .some((other) => other.kind !== "countdown" && overlaps(other)));
  const above = scene.items.filter(
    (other, i) => (i > index || other.kind === "countdown") && overlaps(other),
  );
  const inset = item.style && item.style.border !== "none" ? 5 : 0;
  const clipped = !!inset || above.length > 0;
  const content = (
    <div
      ref={surface}
      style={{
        position: "absolute",
        inset: 0,
        willChange: visible && moving ? "transform" : undefined,
      }}
    >
      <img
        alt=""
        src={layer.src}
        onLoad={() => setLoaded(layer.src)}
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          transform: `translate3d(${(100 * view.x) / view.width}%, ${(100 * view.y) / view.height}%, 0)`,
          width: (100 * view.width) / width + "%",
          height: (100 * view.height) / height + "%",
        }}
      />
      {visible && marks && <SceneMapOverlay {...marks} />}
    </div>
  );
  return (
    <>
      <span
        aria-hidden
        data-map-aspect={layer.width / layer.height}
        className="absolute inset-0 opacity-0"
      >
        {marks && !moving && (
          <SceneMapOverlay
            {...marks}
            navigation={layer.navigation}
            interactive
          />
        )}
      </span>
      {project &&
        createPortal(
          <div
            aria-hidden
            data-local-map={visible || undefined}
            style={{
              position: "absolute",
              ...layout(item.rect),
              display: visible ? "block" : "none",
              overflow: "hidden",
              background: clipped || overVideo ? undefined : "#101218",
            }}
          >
            {visible && overVideo && plane.fit && (
              <VideoWindow
                fit={plane.fit}
                rect={item.rect}
                above={above}
                insetX={(inset * w) / width}
                insetY={(inset * h) / height}
              />
            )}
            {!clipped ? (
              content
            ) : (
              <svg
                width="100%"
                height="100%"
                viewBox={`0 0 ${width} ${height}`}
                preserveAspectRatio="none"
              >
                {/* Leave borders and all higher layers in the received picture. */}
                <mask id={mask} maskUnits="userSpaceOnUse">
                  <rect
                    x={inset}
                    y={inset}
                    width={Math.max(0, width - 2 * inset)}
                    height={Math.max(0, height - 2 * inset)}
                    fill="white"
                  />
                  {above.map(({ id, rect: [a, b, c, d] }) => (
                    <rect
                      key={id}
                      x={((a - x) * width) / w}
                      y={((b - y) * height) / h}
                      width={(c * width) / w}
                      height={(d * height) / h}
                      fill="black"
                    />
                  ))}
                </mask>
                <g mask={`url(#${mask})`}>
                  {!overVideo && <rect {...size} fill="#101218" />}
                  <foreignObject {...size}>{content}</foreignObject>
                </g>
              </svg>
            )}
          </div>,
          plane.node,
        )}
    </>
  );
}

export function MapSurface(
  props: CanvasProps & Projection & { disabled: boolean },
) {
  const { scene, selected, sources, navigation, disabled } = props;
  const pan = useRef<Pan | null>(null);
  const { canvas, button, activeMap, wheelTarget } = useSceneGestures(
    {
      ...props,
      update(next, more) {
        pan.current?.(next);
        props.update(next, more);
      },
    },
    !disabled,
  );
  return (
    <div ref={canvas} className="absolute inset-0 overflow-hidden">
      {scene.items.map((item) => {
        if ((item.kind !== "map" && item.kind !== "battle") || item.hidden)
          return null;
        const { source, label, warning } = describe(item, sources);
        const allowed = !disabled && !warning && !item.locked;
        return (
          <button
            key={item.id}
            type="button"
            aria-label={
              (item.kind === "battle" ? "Battle map · " : "Map · ") + label
            }
            aria-pressed={item.id === selected}
            ref={item === activeMap ? wheelTarget : undefined}
            title={allowed ? label + " · Drag to pan, scroll to zoom" : label}
            style={layout(item.rect)}
            className="absolute touch-none overflow-hidden bg-transparent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ember-400 enabled:cursor-grab enabled:active:cursor-grabbing"
            disabled={!allowed}
            {...(allowed
              ? button(item, source, true, item.id === selected)
              : {})}
          >
            {allowed && source && (
              <MapLayer
                scene={scene}
                plane={props.plane}
                previewing={props.previewing && item.id === selected}
                moving={props.moving && item.id === selected}
                pan={item.id === selected ? pan : null}
                navigation={navigation}
                item={item}
                source={source}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
