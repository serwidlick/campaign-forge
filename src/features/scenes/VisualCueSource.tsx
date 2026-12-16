import type { VisualCue } from "@/lib/types";
import { sourceById, type Scene, type Sources } from "./model";
import { field } from "./scene-style";
import type { VisualFeature } from "./use-visual-features";
import { highlightLayers } from "./visual-cues";

type Settings = {
  cue: VisualCue;
  sources: Sources;
  change: (next: VisualCue) => void;
};

const detailLabels = { pin: "Pin", route: "Route", territory: "Territory" };

export function HighlightSource({
  scene,
  cue,
  sources,
  change,
  features,
}: Settings & {
  scene: Scene;
  features?: VisualFeature[];
}) {
  const maps = highlightLayers(scene);
  const layer = maps.find(
    (item) => item.id === cue.layerId && item.sourceId === cue.sourceId,
  );
  const current = features?.find((feature) => feature.id === cue.featureId);
  return (
    <>
      <label className="block space-y-1">
        <span>Map layer</span>
        <select
          className={field}
          value={layer?.id ?? ""}
          disabled={!maps.length}
          onChange={(e) => {
            const selected = maps.find((m) => m.id === e.target.value);
            if (selected?.sourceId)
              change({
                ...cue,
                layerId: selected.id,
                sourceId: selected.sourceId,
                featureId: undefined,
              });
          }}
        >
          <option value="" disabled>
            {cue.layerId ? "Layer unavailable" : "Choose a map…"}
          </option>
          {maps.map((map, index) => {
            const page = sourceById(sources.map, map.sourceId);
            return (
              <option key={map.id} value={map.id} disabled={!page?.available}>
                {index + 1} · {page?.name ?? "Missing map"}
              </option>
            );
          })}
        </select>
      </label>
      {maps.length > 0 && (
        <label className="block space-y-1">
          <span>Map detail</span>
          <select
            className={field}
            disabled={!features}
            value={current?.id ?? ""}
            onChange={(e) => change({ ...cue, featureId: e.target.value })}
          >
            <option value="" disabled>
              {cue.featureId ? "Detail unavailable" : "Choose a detail…"}
            </option>
            {features?.map(({ id, kind, label }) => (
              <option key={id} value={id}>
                {detailLabels[kind]} · {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {!maps.length && (
        <p className="text-ink-400">Add a shared map to this scene first.</p>
      )}
    </>
  );
}

export function CardSource({ cue, sources, change }: Settings) {
  const artwork = cue.kind === "atmosphere";
  const picture = cue.kind === "image" || artwork;
  const available = sources[picture ? "image" : "portrait"].filter(
    (s) => s.available,
  );
  const current = sourceById(available, cue.sourceId);
  return (
    <>
      <label className="block space-y-1">
        <span>{artwork ? "Artwork" : picture ? "Picture" : "Portrait"}</span>
        <select
          className={field}
          disabled={!available.length}
          value={current?.id ?? ""}
          onChange={(e) => change({ ...cue, sourceId: e.target.value })}
        >
          <option value="" disabled>
            {cue.sourceId ? "Source unavailable" : "Choose a source…"}
          </option>
          {available.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {!available.length && (
        <p className="text-ink-400">
          {picture
            ? "Import a picture in Media first."
            : "Choose a portrait on a page shared with everyone."}
        </p>
      )}
      {artwork ? (
        <p className="text-xs text-ink-400">
          Choose an approved transparent PNG. Artwork stays in this campaign.
        </p>
      ) : (
        <label className="block space-y-1">
          <span>Card position</span>
          <select
            className={field}
            value={cue.placement}
            onChange={(e) =>
              change({
                ...cue,
                placement: e.target.value as VisualCue["placement"],
              })
            }
          >
            <option value="left">Left</option>
            <option value="middle">Centre</option>
            <option value="right">Right</option>
          </select>
        </label>
      )}
    </>
  );
}
