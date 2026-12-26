import { useMemo, useState } from "react";

import { readDrawings } from "@/features/map/drawing-model";
import { readFog } from "@/features/map/fog-model";
import { useCampaignStore } from "@/stores/campaign-store";
import type { Picture } from "./editor-layers";

export const gmViews = ["Players", "Grey fog", "No fog"] as const;
type Mode = (typeof gmViews)[number];
type PrivateMode = Exclude<Mode, "Players">;

// This choice belongs to the GM's current selection, never to a scene item.
// In particular, changing it must not start a live edit or replace a preview.
export function useGmMapView(
  campaignId: string | undefined,
  sceneId: string,
  layerId: string | undefined,
  mapId: string | undefined,
  picture: Pick<Picture, "width" | "height"> | undefined,
) {
  const elements = useCampaignStore((s) => s.elements);
  const map = useMemo(() => {
    if (!campaignId || !layerId || !mapId) return;
    const page = elements.find((e) => e.id === mapId);
    if (page?.type !== "map" || typeof page.image !== "string") return;
    const fog = readFog(page);
    if (!fog?.published) return;
    return {
      key: JSON.stringify([
        campaignId,
        sceneId,
        layerId,
        mapId,
        page.image,
        fog.imageDigest,
      ]),
      path: page.image,
      width: page.width,
      height: page.height,
      revealed: fog.revealed,
      drawings: readDrawings(page.drawings),
    };
  }, [campaignId, sceneId, layerId, mapId, elements]);

  const [choice, setChoice] = useState<{ key: string; mode: PrivateMode }>();
  if (choice && choice.key !== map?.key) setChoice(undefined);
  const ready =
    !!picture && map?.width === picture.width && map.height === picture.height;
  const artwork = useMemo(() => {
    if (!map || !ready || choice?.key !== map.key) return;
    return {
      key: map.key,
      path: map.path,
      revealed: map.revealed,
      drawings: map.drawings,
      mode: choice.mode,
    };
  }, [map, ready, choice]);
  if (!map) return;
  return {
    ready,
    mode: artwork?.mode ?? "Players",
    select: (mode: Mode) =>
      setChoice(mode === "Players" ? undefined : { key: map.key, mode }),
    artwork,
  };
}

export type GmMapView = NonNullable<ReturnType<typeof useGmMapView>>;
