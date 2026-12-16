import {
  itemId,
  newItem,
  newScene,
  type Scene,
  type SceneItem,
  type Rect,
  type FrameStyle,
} from "./model";

type Slot = {
  id: string;
  kind: SceneItem["kind"];
  rect: Rect;
  fit: SceneItem["fit"];
  transparent: boolean;
  annotations: SceneItem["annotations"];
  style?: FrameStyle | null;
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
  version: 1;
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
  return { id: "", version: 1, name: name.trim(), data };
}

export function templateFor(scene: Scene, name: string) {
  return record(name, {
    kind: "template",
    canvas: scene.canvas,
    slots: scene.items.map(
      ({ kind, rect, fit, transparent, annotations, style }) => ({
        id: itemId(),
        kind,
        rect,
        fit,
        transparent,
        annotations,
        style,
      }),
    ),
  });
}

export function instantiate(
  template: RecordOf<"template">,
  name: string,
  order: number,
): Scene {
  const { slots, canvas } = template.data;
  return {
    ...newScene("blank", name, order),
    canvas,
    version: slots.some(
      (s) => s.style || s.kind === "initiative" || s.kind === "battle",
    )
      ? 2
      : 1,
    items: slots.map(
      ({ kind, rect, fit, transparent, annotations, style }) => ({
        ...newItem(kind, undefined, [...rect]),
        fit,
        transparent,
        annotations,
        style,
      }),
    ),
  };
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
