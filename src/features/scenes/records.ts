import {
  itemId,
  newItem,
  newScene,
  numberCountdowns,
  videoTracks,
  type Scene,
  type SceneItem,
  type Rect,
  type FrameStyle,
} from "./model";

import { backgroundFrame, newTrack, type Take } from "./media-model";

type Slot = {
  id: string;
  kind: SceneItem["kind"] | "video";
  rect: Rect;
  fit: SceneItem["fit"];
  transparent: boolean;
  annotations: SceneItem["annotations"];
  style?: FrameStyle | null;
  compact?: boolean;
};

export type Cue = {
  id: string;
  sceneId: string;
  note: string;
  sessionId?: string | null;
  beatId?: string | null;
};
export type RecordData =
  | { kind: "template"; canvas: [number, number]; slots: Slot[] }
  | { kind: "collection"; favourites: boolean; scenes: string[] }
  | { kind: "playlist"; cues: Cue[] }
  | {
      kind: "bookmark";
      mapId: string;
      imageDigest: string;
      view: NonNullable<SceneItem["view"]>;
    };
export type SceneRecord<T extends RecordData = RecordData> = {
  id: string;
  version: 1 | 3;
  revision?: string | null;
  name: string;
  archived?: boolean;
  data: T;
};

export type RecordOf<K extends RecordData["kind"]> = SceneRecord<
  Extract<RecordData, { kind: K }>
>;
export function recordsOf<K extends RecordData["kind"]>(
  records: SceneRecord[] | undefined,
  kind: K,
) {
  return (records ?? []).filter(
    (r): r is RecordOf<K> => r.data.kind === kind && !r.archived,
  );
}
export function record<T extends RecordData>(
  name: string,
  data: T,
): SceneRecord<T> {
  return {
    id: "",
    version: data.kind === "template" ? 3 : 1,
    name: name.trim(),
    data,
  };
}

export function templateFor(scene: Scene, name: string) {
  function slot(
    { rect, fit, transparent, annotations, style, compact }: SceneItem,
    kind: Slot["kind"],
  ): Slot {
    return {
      id: itemId(),
      kind,
      rect,
      fit,
      transparent,
      annotations,
      style,
      ...(compact && { compact }),
    };
  }
  return record(name, {
    kind: "template",
    canvas: scene.canvas,
    slots: [
      ...scene.items.map((item) => slot(item, item.kind)),
      ...videoTracks(scene).map((t) =>
        slot(backgroundFrame(t, t.video), "video"),
      ),
    ],
  });
}

export function instantiate(
  template: RecordOf<"template">,
  name: string,
  order: number,
  fills: ReadonlyMap<string, Take> = new Map(),
): Scene {
  const { slots, canvas } = template.data;
  const scene = newScene("blank", name, order);
  scene.canvas = [...canvas];
  for (const {
    id,
    kind,
    rect,
    fit,
    transparent,
    annotations,
    style,
    compact,
  } of slots) {
    if (kind === "video") {
      const take = fills.get(id);
      if (!take) continue;
      const track = newTrack(take, "video", true);
      track.video = {
        ...track.video!,
        rect: [...rect],
        fit,
        border: style?.border,
      };
      (scene.tracks ??= []).push(track);
    } else {
      scene.items.push({
        ...newItem(kind, undefined, [...rect]),
        ...(compact && { compact }),
        fit,
        transparent,
        annotations,
        style,
      });
    }
  }
  scene.items = numberCountdowns(scene.items);
  return scene;
}

export function toggleMember(collection: RecordOf<"collection">, id: string) {
  const { data } = collection;
  const scenes = data.scenes.includes(id)
    ? data.scenes.filter((s) => s !== id)
    : [...data.scenes, id];
  return { ...collection, data: { ...data, scenes } };
}

export function cue(sceneId: string): Cue {
  return { id: itemId(), sceneId, note: "" };
}
