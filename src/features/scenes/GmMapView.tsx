import { CloudFog } from "lucide-react";
import { useId, useMemo, useState, type CSSProperties } from "react";

import { FogMask } from "@/features/map/FogMask";
import { outline } from "@/features/map/fog-model";
import { useMapImage } from "@/features/map/use-map-image";
import { storage } from "@/lib/tauri";
import { choice } from "./scene-style";
import { gmViews, type GmMapView } from "./use-gm-map-view";

export function GmMapControls({ view }: { view: GmMapView }) {
  return (
    <div role="group" aria-label="GM map view" className="space-y-1.5">
      <div className="flex items-center gap-1.5 font-medium text-ink-100">
        <CloudFog size={14} />
        GM map view
      </div>
      <div className="grid grid-cols-3 rounded-md border border-ink-700 bg-ink-950 p-0.5">
        {gmViews.map((mode) => (
          <button
            key={mode}
            type="button"
            className={choice + " whitespace-nowrap px-0"}
            aria-pressed={view.mode === mode}
            disabled={mode !== "Players" && !view.ready}
            onClick={() => view.select(mode)}
          >
            {mode}
          </button>
        ))}
      </div>
      <p className="text-ink-300">Preview and screens keep the saved fog.</p>
    </div>
  );
}

// The host-rendered player image stays underneath. In Grey fog, only the
// covered regions get extra pixels. Marks and hit targets stay on top.
export function GmMapArtwork({
  artwork,
  width,
  height,
  style,
}: {
  artwork: NonNullable<GmMapView["artwork"]>;
  width: number;
  height: number;
  style: CSSProperties;
}) {
  const mask = useId();
  const paths = useMemo(
    () => artwork.revealed.map(outline),
    [artwork.revealed],
  );
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const url = useMapImage(artwork.path, storage.readAsset, setError);
  const grey = artwork.mode === "Grey fog";
  return (
    <>
      {url && !error && (
        <svg
          data-original={loaded && !grey ? "" : undefined}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="absolute left-0 top-0"
          style={style}
        >
          {grey && (
            <FogMask id={mask} width={width} height={height} paths={paths} />
          )}
          <image
            href={url}
            width={width}
            height={height}
            preserveAspectRatio="none"
            mask={grey ? `url(#${mask})` : undefined}
            style={{
              filter: grey ? "grayscale(1) brightness(0.75)" : undefined,
            }}
            onLoad={() => setLoaded(true)}
            onError={() => setError("Could not display this image.")}
          />
        </svg>
      )}
      <span className="absolute right-1.5 top-1.5 z-10 rounded bg-ink-950/95 px-2 py-1 text-[11px] font-medium text-ember-300">
        {error
          ? "GM image unavailable · Players view"
          : loaded
            ? "GM only · " + artwork.mode
            : "Loading GM image…"}
      </span>
    </>
  );
}
