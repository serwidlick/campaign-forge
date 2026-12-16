import { videoTracks, type Scene } from "../model";

// The audio inspector follows its own track. A video can be selected in
// either workspace without disturbing the other workspace's selection.
export interface Selection {
  layer?: string;
  trackId?: string;
  grouped: string[];
}

function firstLayer(scene: Scene) {
  if (scene.items[0]) return scene.items[0].id;
  const videos = videoTracks(scene).reverse();
  return (videos.find((t) => !t.video.hidden) ?? videos[0])?.id;
}

export function initialSelection(scene: Scene): Selection {
  return { layer: firstLayer(scene), grouped: [] };
}

export function layerGroup(scene: Scene, { layer, grouped }: Selection) {
  return scene.items
    .filter((item) => item.id === layer || grouped.includes(item.id))
    .map((item) => item.id);
}

export function selectLayer(
  scene: Scene,
  selection: Selection,
  layer?: string,
  toggle = false,
): Selection {
  if (!toggle && layer === selection.layer) return selection;
  const group = layerGroup(scene, selection);
  // Group movement works on foreground layers only. Videos use track geometry.
  if (toggle && layer && scene.items.some((item) => item.id === layer)) {
    const next = group.includes(layer)
      ? group.filter((id) => id !== layer)
      : [...group, layer];
    return { ...selection, layer: next.at(-1), grouped: next };
  }
  const grouped = layer && group.includes(layer) ? group : [];
  return { ...selection, layer, grouped };
}

// Ordinary saves keep IDs. Duplicating a scene regenerates them but preserves
// item and track order, so map each selection to its counterpart in the copy.
export function savedSelection(
  before: Scene,
  after: Scene,
  selection: Selection,
): Selection {
  function remap(
    id: string | undefined,
    from: { id: string }[],
    to: { id: string }[],
  ) {
    if (!id) return;
    if (to.some((entry) => entry.id === id)) return id;
    return to[from.findIndex((entry) => entry.id === id)]?.id;
  }
  const item = (id?: string) => remap(id, before.items, after.items);
  const track = (id?: string) =>
    remap(id, before.tracks ?? [], after.tracks ?? []);
  return {
    layer: selection.layer
      ? (item(selection.layer) ?? track(selection.layer) ?? firstLayer(after))
      : undefined,
    trackId: track(selection.trackId),
    grouped: selection.grouped.flatMap((id) => item(id) ?? []),
  };
}

export function historySelection(
  before: Scene,
  after: Scene,
  selection: Selection,
): Selection {
  const restored = after.items.find(
    (item) => !before.items.some((old) => old.id === item.id),
  );
  const restoredTrack = after.tracks?.find(
    (track) => !before.tracks?.some((old) => old.id === track.id),
  );
  const exists =
    after.items.some((item) => item.id === selection.layer) ||
    after.tracks?.some((t) => t.video && t.id === selection.layer);
  const layer =
    restored?.id ?? (restoredTrack?.video ? restoredTrack.id : undefined);
  const trackId =
    restoredTrack && !restoredTrack.video
      ? restoredTrack.id
      : selection.trackId;
  if (layer || !exists) return { layer, trackId, grouped: [] };
  return { ...selection, trackId, grouped: layerGroup(after, selection) };
}
