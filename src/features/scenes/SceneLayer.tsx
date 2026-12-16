import { memo, useState } from "react";

import {
  type createLayerReader,
  type KindWithSource,
  type Layer,
  useLayer,
  viewport,
} from "./editor-layers";
import type { SceneItem, Source } from "./model";
import { GmMapArtwork } from "./GmMapView";
import type { GmMapView } from "./use-gm-map-view";
import { LayerText } from "./LayerText";
import { TurnOrderLayer } from "./TurnOrderLayer";
import { SceneMapOverlay } from "./SceneMapOverlay";

interface Frame {
  width: number;
  height: number;
  font: string;
  appearance?: SceneItem["style"];
  selectedMark?: string;
  interactive?: boolean;
  /** Keep the confirmed screen image in place while the canvas loads. */
  monitor?: boolean;
  gmArtwork?: GmMapView["artwork"];
}

type Appearance = Pick<SceneItem, "view" | "fit" | "kind">;

function PictureLayer({
  picture,
  item,
  gmArtwork,
  monitor,
  ...frame
}: Frame & {
  picture: Extract<Layer, { src: string }>;
  item: Appearance;
}) {
  const { width, height } = frame;
  const view = viewport(item, width, height, picture);
  const style = {
    transform: `translate(${(100 * view.x) / view.width}%, ${(100 * view.y) / view.height}%)`,
    width: (view.width / width) * 100 + "%",
    height: (view.height / height) * 100 + "%",
  };
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  if (failed === picture.src)
    return (
      <span data-layer-pending className="text-amber-200">
        Picture unavailable
      </span>
    );
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 isolate overflow-hidden"
    >
      {/* Keep the masked fallback until the original loads, then remove it
          from the composite so transparent PNGs retain their alpha. */}
      <img
        alt=""
        draggable={false}
        className="absolute left-0 top-0 max-w-none has-[+[data-original]]:invisible"
        src={picture.src}
        data-layer-pending={
          monitor && loaded !== picture.src ? true : undefined
        }
        onLoad={monitor ? () => setLoaded(picture.src) : undefined}
        onError={() => setFailed(picture.src)}
        style={style}
      />
      {gmArtwork && (
        <GmMapArtwork
          key={gmArtwork.key}
          artwork={gmArtwork}
          width={picture.width}
          height={picture.height}
          style={style}
        />
      )}
      {picture.annotations && (
        <SceneMapOverlay
          {...frame}
          annotations={picture.annotations}
          navigation={picture.navigation}
          view={view}
        />
      )}
      {picture.annotationError && (
        <span className="absolute inset-x-0 bottom-0 bg-ink-950/90 p-1 text-amber-200">
          {picture.annotationError}
        </span>
      )}
    </span>
  );
}

// Remount by source key, never by geometry. The image node and browser
// decode survive all local pan, fit, zoom and resize operations.
export const SceneLayer = memo(function SceneLayer({
  reader,
  campaignId,
  kind,
  source,
  fit,
  view,
  annotations,
  ...frame
}: Frame &
  Pick<SceneItem, "view" | "fit" | "annotations"> & {
    reader: ReturnType<typeof createLayerReader>;
    campaignId: string;
    kind: KindWithSource;
    source: Source;
  }) {
  const { key, layer } = useLayer(
    reader,
    campaignId,
    kind,
    source,
    annotations,
  );
  if (!layer)
    return (
      <span data-layer-pending role="status" className="text-ink-300">
        Loading…
      </span>
    );
  if ("error" in layer)
    return (
      <span
        data-layer-pending
        className="line-clamp-3 text-amber-200"
        title={layer.error}
      >
        {layer.error}
      </span>
    );
  if ("text" in layer) {
    if (kind === "initiative" && layer.board)
      return <TurnOrderLayer board={layer.board} {...frame} />;
    return (
      <LayerText text={layer.text} handout={kind === "handout"} {...frame} />
    );
  }
  return (
    <PictureLayer
      key={key}
      item={{ kind, fit, view }}
      picture={layer}
      {...frame}
    />
  );
});
