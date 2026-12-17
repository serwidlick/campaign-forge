import { useMemo, useState } from "react";
import {
  describe,
  labels,
  numberCountdowns,
  type Scene,
  type SceneItem,
  type SceneTrack,
  type Sources,
} from "./model";

export type LayerIdentity = { name: string; type: string; title: string };

// A reorder changes the paint stack, not which copy the GM is working on.
// Keep only the first-seen IDs for this editor session, including removed
// items that Undo can restore. The first save assigns a scene ID in place.
export function useLayerNames(
  campaignId: string | undefined,
  scene: Scene,
  videos: SceneTrack[],
  sources: Sources,
) {
  const [known, setKnown] = useState(() => ({
    campaignId,
    sceneId: scene.id,
    ids: scene.items.map((item) => item.id),
  }));
  const reset =
    known.campaignId !== campaignId ||
    (!!known.sceneId && known.sceneId !== scene.id);
  const ids = useMemo(() => {
    const order = reset ? [] : known.ids;
    const added = scene.items.filter((item) => !order.includes(item.id));
    return added.length ? [...order, ...added.map((item) => item.id)] : order;
  }, [known.ids, reset, scene.items]);
  if (reset || ids !== known.ids || known.sceneId !== scene.id) {
    setKnown({ campaignId, sceneId: scene.id, ids });
  }
  return useMemo(
    () => layerNames(scene.items, videos, sources, ids),
    [scene.items, videos, sources, ids],
  );
}

// Derive names from the entire stack, including hidden layers. Hiding a
// duplicate must not rename the other one while the GM is using it.
export function layerNames(
  items: SceneItem[],
  videos: SceneTrack[],
  sources: Sources,
  order: string[] = items.map((item) => item.id),
) {
  const rows = numberCountdowns(items).map((item) => ({
    id: item.id,
    countdownNumber: item.countdownNumber,
    kind: item.kind,
    label: describe(item, sources).label,
  }));
  rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const names = new Map<string, LayerIdentity>();
  for (const row of rows) {
    const matches = rows.filter((other) => other.label === row.label);
    const copies = matches.filter((other) => other.kind === row.kind);
    const number =
      row.countdownNumber ??
      (copies.length > 1 ? copies.indexOf(row) + 1 : undefined);
    const type = labels[row.kind] + (number ? " " + number : "");
    const title =
      row.label === labels[row.kind] ? type : type + " · " + row.label;
    const duplicate =
      !!row.countdownNumber ||
      matches.length > 1 ||
      videos.some((video) => video.name === row.label);
    names.set(row.id, { name: duplicate ? title : row.label, type, title });
  }
  // Video numbers denote stack position across rehearsal, routing and audio.
  videos.forEach((video, index) => {
    const type = videos.length > 1 ? "Video " + (index + 1) : "Video";
    const title = type + " · " + video.name;
    const duplicate =
      videos.length > 1 || rows.some((row) => row.label === video.name);
    names.set(video.id, { name: duplicate ? title : video.name, type, title });
  });
  return names;
}
