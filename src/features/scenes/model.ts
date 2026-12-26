import { playbackRevision } from "../../../src-tauri/web/playback-revision.js";
import { createIdLookup } from "./library/by-id";
import { itemId } from "./scene-id";
export { itemId } from "./scene-id";
import { cloneAppearance, hasArtwork } from "./effects/recipes";
import { sameVisualCue } from "./visual-presets";
import {
  mapAnnotations,
  sameDetails,
  type MapAnnotations,
} from "./map-details";
import type { SceneRecord } from "./records";
import { portraitOf } from "@/features/images/portrait-model";
import { published } from "@/features/map/fog-model";
import { mapLinks } from "@/features/map/map-model";
import { audienceOf } from "@/features/table/players-model";
import type {
  ElementSummary,
  PagedScreenSource,
  VisualCue,
  VisualCueGroup,
} from "@/lib/types";

export type Rect = [number, number, number, number];
export type Kind =
  | "map"
  | "portrait"
  | "image"
  | "handout"
  | "initiative"
  | "battle"
  | "text"
  | WidgetKind;

export type WidgetKind = "progress" | "date" | "dice" | "countdown";
export function isWidget(kind: Kind): kind is WidgetKind {
  return (
    kind === "progress" ||
    kind === "date" ||
    kind === "dice" ||
    kind === "countdown"
  );
}
export function hasSource(kind: Kind): kind is keyof Sources {
  return kind !== "text" && !isWidget(kind);
}
function defaults(kind: Kind): Partial<SceneItem> {
  if (kind === "countdown") return { durationSeconds: 60 };
  if (kind === "progress")
    return { progress: { value: 0, total: 6 }, text: "Progress" };
  return {};
}
export type Template = "blank" | "full" | "side" | "split" | "introduction";

export interface FrameStyle {
  border: "none" | "white" | "gold";
  align: "left" | "center" | "right" | "auto";
  placement: "top" | "middle" | "bottom";
}

export interface SceneItem {
  id: string;
  kind: Kind;
  sourceId?: string | null;
  text?: string | null;
  rect: Rect;
  fit: "contain" | "cover";
  transparent: boolean;
  view?: { center: [number, number]; zoom: number } | null;
  hidden: boolean;
  locked: boolean;
  frameLocked?: boolean;
  compact?: boolean;
  durationSeconds?: number;
  countdownNumber?: number;
  progress?: { value: number; total: number };
  dice?: { sides: number; values: number[] };
  style?: FrameStyle | null;
  annotations: MapAnnotations;
}

export interface AudioGroup {
  id: string;
  name: string;
  mode: "together" | "playlist" | "cues";
  repeat?: boolean;
  shuffle?: boolean;
  continueOnShow?: boolean;
  duckMusic?: boolean;
  level?: number;
}

export interface Scene {
  id: string;
  name: string;
  version: number;
  order: number;
  canvas: [number, number];
  items: SceneItem[];
  notes: string;
  visualCues?: VisualCue[];
  visualCueGroups?: VisualCueGroup[];
  tracks?: SceneTrack[];
  audioGroups?: AudioGroup[];
  master?: number;
  crossfadeMs?: number;
  revision?: string | null;
}

export interface VideoSettings {
  rect: Rect;
  frameLocked?: boolean;
  border?: FrameStyle["border"];
  crop?: { zoom: number; x: number; y: number } | null;
  fit: "contain" | "cover";
  hidden: boolean;
  locked: boolean;
  rate: number;
  posterMs: number;
  end: "hold" | "poster" | "blank";
  audio: boolean;
}

export interface SceneTrack {
  id: string;
  groupId?: string;
  loopGapMs?: [number, number];
  cueEvent?: "show" | "turn";
  clipId: string;
  cutId: string;
  name: string;
  kind: "music" | "ambience" | "dialogue" | "effect" | "video";
  level: number;
  pan: number;
  muted: boolean;
  loop: boolean;
  manual: boolean;
  fadeInMs: number;
  fadeOutMs: number;
  delayMs: number;
  loopStartMs?: number | null;
  loopEndMs?: number | null;
  overlap?: boolean;
  repeatUntilStopped?: boolean;
  continueOnShow?: boolean;
  lowerDuringCues: boolean;
  video?: VideoSettings | null;
}

export function lowersDuringCues(track: SceneTrack) {
  return track.lowerDuringCues;
}

export interface Media {
  id: string;
  name: string;
  approved: boolean;
  revision: string;
  size?: number;
}

export interface Clip {
  id: string;
  name: string;
  revision: string;
  /** A finished copy with only sound is an MP4 file listed as "m4a". */
  extension: "mp3" | "wav" | "mp4" | "m4a";
  /** Came from an adventure pack without the recording it was cut from. */
  standalone?: boolean;
  codec: string;
  durationMs: number;
  size: number;
  status: "ready" | "missing" | "changed";
  audioTracks: number;
  cuts?: Cut[];
  unreadableCuts?: string[];
}

export type Cut = {
  id: string;
  revision: string;
  startMs: number;
  endMs: number;
  audioTrack: number | null;
  remuxedVideo?: boolean;
  remuxedAudio?: boolean;
  approved: boolean;
  previousApproval?: boolean;
  size: number;
  status: Clip["status"] | "settingsChanged";
} & (
  | {
      video: true;
      videoCodec: string;
      videoTiming?: { lastSampleMs: number; mediaEndMs: number };
    }
  | { video: false; videoCodec?: never }
);

export const sceneVersion = 14;

export function isCurrentLibrary(library: Library) {
  return (
    library.sceneVersion === sceneVersion &&
    library.playbackRevision === playbackRevision
  );
}

export interface Library {
  sceneChecks?: boolean;
  scenes: Scene[];
  media: Media[];
  clips?: Clip[];
  /** Bundled, ready-to-play loops, separate from the campaign's editable files. */
  builtInSounds?: Clip[];
  warnings?: string[];
  sceneVersion?: number;
  playbackRevision?: number;
  records?: SceneRecord[];
  trash?: Scene[];
}

export const labels: Record<Kind, string> = {
  map: "Map",
  image: "Image",
  portrait: "Portrait",
  handout: "Handout",
  initiative: "Turn order",
  battle: "Battle map",
  text: "Text",
  countdown: "Countdown",
  progress: "Progress tracker",
  date: "World date",
  dice: "Dice result",
};
export const maxItems = 16;
export const maxTracks = 16;
export const sourceType = "application/x-campaign-forge-scene-source";

// Reserve hidden clocks too. Earlier drafts have no numbers, so assign
// the first free number in stack order before changing that order.
export function numberCountdowns(items: SceneItem[]) {
  if (!items.some((i) => i.kind === "countdown" && !i.countdownNumber))
    return items;
  const used = new Set(items.map((i) => i.countdownNumber));
  let number = 1;
  return items.map((item) => {
    if (item.kind !== "countdown" || item.countdownNumber) return item;
    while (used.has(number)) number++;
    return { ...item, countdownNumber: number++ };
  });
}

export function newItem(
  kind: Kind,
  sourceId?: string,
  rect: Rect = [0, 0, 1, 1],
): SceneItem {
  return {
    ...defaults(kind),
    id: itemId(),
    kind,
    sourceId,
    rect,
    fit: "contain",
    transparent: false,
    hidden: false,
    locked: false,
    annotations: mapAnnotations(kind === "map"),
  };
}

export function newScene(
  template: Template = "blank",
  name = "New scene",
  order = 10,
  portrait = false,
): Scene {
  const items: SceneItem[] = [];
  if (template === "full") items.push(newItem("image"));
  if (template === "side")
    items.push(
      newItem("map", undefined, [0, 0, 0.7, 1]),
      newItem("portrait", undefined, [0.7, 0, 0.3, 1]),
    );
  if (template === "split")
    items.push(
      newItem("image", undefined, [0, 0, 0.5, 1]),
      newItem("image", undefined, [0.5, 0, 0.5, 1]),
    );
  if (template === "introduction") {
    items.push(
      {
        ...newItem(
          "portrait",
          undefined,
          portrait ? [0.08, 0.045, 0.84, 0.64] : [0.055, 0.07, 0.4, 0.86],
        ),
        fit: "cover",
        style: { border: "gold", placement: "middle", align: "center" },
      },
      {
        ...newItem(
          "text",
          undefined,
          portrait ? [0.04, 0.71, 0.92, 0.24] : [0.485, 0.17, 0.475, 0.66],
        ),
        transparent: true,
        style: { border: "none", placement: "middle", align: "center" },
      },
    );
  }
  return {
    id: "",
    version: sceneVersion,
    audioGroups: [
      { id: itemId(), name: "Music", mode: "playlist", level: 1, repeat: true },
      { id: itemId(), name: "Ambience", mode: "together", level: 1 },
      { id: itemId(), name: "Cues", mode: "cues", level: 1 },
    ],
    name,
    order,
    canvas: portrait ? [9, 16] : [16, 9],
    items,
    notes: "",
  };
}

export function encounterItems(
  sourceId: string,
  portrait: boolean,
  part: "both" | "battle" | "initiative" = "both",
): SceneItem[] {
  if (part !== "both") return [newItem(part, sourceId)];
  return [
    newItem("battle", sourceId, portrait ? [0, 0, 1, 0.65] : [0, 0, 0.7, 1]),
    newItem(
      "initiative",
      sourceId,
      portrait ? [0, 0.65, 1, 0.35] : [0.7, 0, 0.3, 1],
    ),
  ];
}

export function duplicate(scene: Scene, order: number): Scene {
  const groupIds = new Map(scene.audioGroups?.map((g) => [g.id, itemId()]));
  const cueGroupIds = new Map(
    scene.visualCueGroups?.map((g) => [g.id, itemId()]),
  );
  const trackIds = new Map(scene.tracks?.map((t) => [t.id, itemId()]));
  const layerIds = new Map(scene.items.map((i) => [i.id, itemId()]));
  return {
    ...scene,
    id: "",
    revision: null,
    name:
      (Array.from(scene.name).slice(0, 153).join("") || "New scene") +
      " (copy)",
    order,
    items: scene.items.map((item) => ({ ...item, id: layerIds.get(item.id)! })),
    ...(scene.visualCueGroups && {
      visualCueGroups: scene.visualCueGroups.map((group) => ({
        ...group,
        id: cueGroupIds.get(group.id)!,
      })),
    }),
    ...(scene.visualCues && {
      visualCues: scene.visualCues.map((cue) => ({
        ...cloneAppearance(cue),
        id: itemId(),
        ...(cue.groupId && { groupId: cueGroupIds.get(cue.groupId) }),
        ...(cue.trackId && {
          trackId: trackIds.get(cue.trackId) ?? cue.trackId,
        }),
        ...(cue.layerId && {
          layerId: layerIds.get(cue.layerId) ?? cue.layerId,
        }),
      })),
    }),
    ...(scene.audioGroups && {
      audioGroups: scene.audioGroups.map((group) => ({
        ...group,
        id: groupIds.get(group.id)!,
      })),
    }),
    ...(scene.tracks && {
      tracks: scene.tracks.map((track) => ({
        ...track,
        id: trackIds.get(track.id)!,
        ...(track.groupId && { groupId: groupIds.get(track.groupId) }),
      })),
    }),
  };
}

// Timers and turn boards use fixed alignment. Resolve inherited Auto to
// their renderer's default, including scenes saved before the swap fix.
export function styleForKind(
  kind: Kind,
  style: SceneItem["style"],
): SceneItem["style"] {
  if (style?.align !== "auto") return style;
  if (kind === "countdown") return { ...style, align: "center" };
  if (kind === "initiative") return { ...style, align: "left" };
  return style;
}

export function swap(
  item: SceneItem,
  kind: Kind,
  sourceId?: string,
): SceneItem {
  if (item.locked) return item;
  return {
    ...item,
    ...(item.kind === "initiative" &&
      kind !== "initiative" && { compact: undefined }),
    ...(item.kind === "countdown" && {
      durationSeconds: undefined,
      ...(kind !== "countdown" && { countdownNumber: undefined }),
    }),
    ...(item.style && { style: styleForKind(kind, item.style) }),
    ...(item.kind === "progress" && { progress: undefined }),
    ...(item.kind === "dice" && { dice: undefined }),
    kind,
    sourceId,
    fit: "contain",
    view: null,
    annotations:
      kind === "map" && item.kind === "map" && item.sourceId
        ? item.annotations
        : mapAnnotations(kind === "map"),
    text: null,
    ...defaults(kind),
  };
}

// Each edit to a frame stays on the canvas. Move preserves dimensions,
// resize preserves the top-left corner. Round away pointer noise.
const clamp = (value: number, max: number, min = 0) =>
  Math.min(max, Math.max(min, Math.round(value * 1e6) / 1e6));
export function transform(
  [x, y, w, h]: Rect,
  mode: "move" | "resize",
  dx: number,
  dy: number,
): Rect {
  return mode === "move"
    ? [clamp(x + dx, 1 - w), clamp(y + dy, 1 - h), w, h]
    : [x, y, clamp(w + dx, 1 - x, 0.01), clamp(h + dy, 1 - y, 0.01)];
}

// Battle frames use the approved encounter artwork, never the map navigation
// or GM-only data behind it. Photos share the gesture but cannot pan off edge.
export function hasCamera(item: Pick<SceneItem, "kind">) {
  return (
    item.kind === "map" ||
    item.kind === "battle" ||
    item.kind === "image" ||
    item.kind === "portrait"
  );
}

export function cropCenter(point: number, fraction: number) {
  const edge = Math.min(1, fraction) / 2;
  return Math.max(edge, Math.min(1 - edge, point));
}

export function pan(
  item: SceneItem,
  dx: number,
  dy: number,
  frameAspect = 1,
  sourceAspect = frameAspect,
  nextZoom = item.view?.zoom ?? 1,
) {
  const {
    center: [x, y],
    zoom,
  } = item.view ?? { center: [0.5, 0.5], zoom: 1 };
  // Convert frame-relative pointer travel to image-relative motion using the
  // same uniform fit or crop as the host, including the letterboxed axis.
  const ratio = frameAspect / sourceAspect;
  const scale =
    zoom * (item.fit === "cover" ? Math.max(ratio, 1) : Math.min(ratio, 1));
  const picture = item.kind === "image" || item.kind === "portrait";
  function shift(point: number, distance: number, span: number) {
    if (!picture) return clamp(point - distance * span, 1);
    // A new frame or a replacement picture can crop the requested centre.
    // Begin from the actual visible position, including a letterboxed axis.
    const start = cropCenter(point, span);
    return cropCenter(start - distance * span, (span * zoom) / nextZoom);
  }
  return {
    ...item,
    view: {
      ...item.view,
      center: [shift(x, dx, ratio / scale), shift(y, dy, 1 / scale)],
      zoom: nextZoom,
    },
  } satisfies SceneItem;
}

// Keep the map coordinate under the cursor stationary as the view scales.
// The frame, keyboard and inspector controls zoom about the centre by default.
export function zoomMap(
  item: SceneItem,
  requested: number,
  x = 0.5,
  y = 0.5,
  frameAspect = 1,
  sourceAspect = frameAspect,
): SceneItem {
  const zoom = clamp(requested, 8, 1);
  const current = item.view?.zoom ?? 1;
  if (current === zoom || item.locked || !hasCamera(item)) return item;
  const offset = current / zoom - 1;
  return pan(
    item,
    (x - 0.5) * offset,
    (y - 0.5) * offset,
    frameAspect,
    sourceAspect,
    zoom,
  );
}

export function layerNeighbour(
  items: SceneItem[],
  index: number,
  step: 1 | -1,
) {
  const item = items[index];
  if (!item || item.locked) return -1;
  for (let i = index + step; i >= 0 && i < items.length; i += step)
    if ((items[i]!.kind === "countdown") === (item.kind === "countdown"))
      return i;
  return -1;
}

export function removeLayer(items: SceneItem[], layer: SceneItem) {
  return numberCountdowns(items).filter((item) => item.id !== layer.id);
}

export function moveLayer(items: SceneItem[], index: number, step: 1 | -1) {
  const target = layerNeighbour(items, index, step);
  if (target === -1) return items;
  const numbered =
    items[index]!.kind === "countdown" ? numberCountdowns(items) : items;
  const next = [...numbered];
  next[index] = numbered[target]!;
  next[target] = numbered[index]!;
  return next;
}

export function playOrder(scenes: Scene[], index: number, step: 1 | -1) {
  const adjacent = scenes[index + step];
  if (!adjacent) return;
  let next = index + 2 * step;
  while (scenes[next]?.order === adjacent.order) next += step;
  const beyond = scenes[next];
  return beyond
    ? (adjacent.order + beyond.order) / 2
    : adjacent.order + step * 10;
}

export interface Source {
  id: string;
  name: string;
  /** The GM can choose this source directly for a screen. */
  available: boolean;
  /** Following a link from a shared map still requires a public destination. */
  publicLink?: boolean;
  revision?: string;
  links?: string[];
  aspect?: number;
}

export type Sources = Record<
  Exclude<Kind, "text" | WidgetKind>,
  readonly Source[]
>;

export function searchByName<T extends { name: string }>(
  entries: readonly T[],
  query: string,
) {
  const needle = query.trim().toLowerCase();
  return needle
    ? entries.filter((entry) => entry.name.toLowerCase().includes(needle))
    : entries;
}

export const sourceById = createIdLookup<Source>();
export const clipById = createIdLookup<Clip>();
export const cutById = createIdLookup<Cut>();

export function playbackClip(library: Library, id: string) {
  return clipById(library.builtInSounds, id) ?? clipById(library.clips, id);
}

// The store replaces immutable summaries on save, even within one timestamp
// second. Give each snapshot a local identity so layers also refresh after
// edits to linked pages, without serializing the mask or every vertex.
const snapshots = new WeakMap<ElementSummary, number>();
let nextSnapshot = 0;
function snapshot(page: ElementSummary | undefined) {
  if (!page) return 0;
  let id = snapshots.get(page);
  if (!id) {
    id = ++nextSnapshot;
    snapshots.set(page, id);
  }
  return id;
}

// Advisory for private drafts. Only the host can authorise the rendered pixels.
export function catalog(elements: ElementSummary[], media: Media[]): Sources {
  const sources: Record<keyof Sources, Source[]> = {
    map: [],
    portrait: [],
    handout: [],
    initiative: [],
    battle: [],
    image: media.map(({ id, name, approved, revision }) => ({
      id,
      name,
      available: approved,
      revision,
    })),
  };
  const pages = new Map(elements.map((element) => [element.id, element]));
  for (const element of elements) {
    // Choosing a source for a TV is independent of sharing its page with
    // seated players. Protected artwork must go through the saved fog mask.
    const secret = element.type === "secret" || element.secret !== undefined;
    if (secret) continue;
    const protectedPage = "fog" in element;
    const publicLink = published(element) && audienceOf(element)?.length === 0;
    const source = {
      id: element.id,
      name: element.name,
      available: !protectedPage,
      revision: String(snapshot(element)),
    };
    const linked = (links: string[] = []) => ({
      ...source,
      links,
      revision: [
        source.revision,
        ...links.map((id) => snapshot(pages.get(id))),
      ].join("."),
    });
    if (
      element.type === "map" &&
      typeof element.image === "string" &&
      element.image
    ) {
      sources.map.push({
        ...linked(mapLinks(element)),
        available: !protectedPage || publicLink,
        publicLink,
        aspect:
          typeof element.width === "number" &&
          element.width > 0 &&
          typeof element.height === "number" &&
          element.height > 0
            ? element.width / element.height
            : undefined,
      });
    }
    if (portraitOf(element)) sources.portrait.push(source);
    if (element.type === "encounter") {
      const links = Array.isArray(element.combatants)
        ? element.combatants.flatMap((c) =>
            typeof c?.element === "string" ? [c.element] : [],
          )
        : [];
      sources.initiative.push(linked(links));
      // The board is the encounter's map with a token per combatant, so it
      // goes stale when the map, the encounter or a linked page changes.
      const battle = element.battle as { map?: unknown } | undefined;
      if (typeof battle?.map === "string" && battle.map)
        sources.battle.push(linked([...links, battle.map]));
    }
    sources.handout.push({
      ...linked(element.links),
      publicLink: !protectedPage && publicLink,
    });
  }
  for (const list of Object.values(sources))
    list.sort((a: Source, b: Source) => a.name.localeCompare(b.name));
  return sources;
}

// Pages replace the whole picture. Never flatten several items into a clue
// or include hidden layers, scene metadata or GM notes in a text request.
export function pagedSource(
  scene: Scene,
  sources: Sources,
): PagedScreenSource | undefined {
  return pageEligibility(scene, sources).source;
}

export function pageEligibility(
  scene: Scene,
  sources: Sources,
): { source?: PagedScreenSource; reason?: string } {
  if (hasSceneMedia(scene))
    return { reason: "Hide videos and remove audio tracks to use pages." };
  if (scene.visualCues?.length)
    return { reason: "Remove visual cues to use pages." };
  const visible = scene.items.filter((item) => !item.hidden);
  const item = visible[0];
  if (
    visible.length !== 1 ||
    !item ||
    (item.kind !== "text" && item.kind !== "handout")
  )
    return { reason: "Leave one Text or Handout layer visible to use pages." };
  if (item.kind === "text") {
    const message = item.text?.trim();
    if (!message || Array.from(message).length > 2000)
      return { reason: "Use 1–2,000 characters of plain text for pages." };
    return { source: { message } };
  }
  const page = sourceById(sources.handout, item.sourceId);
  return page?.available
    ? { source: { id: page.id } }
    : { reason: "Choose an available handout to use pages." };
}

export function describe(item: SceneItem, sources: Sources) {
  const { kind, sourceId } = item;
  if (isWidget(kind))
    return {
      label:
        kind === "progress"
          ? item.text?.trim() || labels.progress
          : labels[kind],
      warning: null,
      source: undefined,
    };
  if (kind === "text") {
    const text = item.text?.trim();
    return {
      label: text || "Text",
      warning: text ? null : "Add text",
      source: undefined,
    };
  }
  const source = sourceById(sources[kind], sourceId);
  const warning = !sourceId
    ? "Choose a source"
    : !source
      ? "Missing source"
      : !source.available
        ? kind === "image"
          ? "Private"
          : "Protected"
        : null;
  return { label: source?.name ?? labels[kind], warning, source };
}

export function placeholderAction(item: SceneItem) {
  if (isWidget(item.kind)) return null;
  if (item.kind === "text") return item.text?.trim() ? null : "Add caption";
  return !item.sourceId ? "Choose " + labels[item.kind].toLowerCase() : null;
}

export function references(scene: Scene, id: string) {
  return (
    !!scene.tracks?.some((t) => t.clipId === id) ||
    !!scene.visualCues?.some(
      (cue) => (cue.kind === "image" || hasArtwork(cue)) && cue.sourceId === id,
    ) ||
    scene.items.some((item) => item.kind === "image" && item.sourceId === id)
  );
}

export function hasSceneMedia(scene: Scene) {
  return !!scene.tracks?.some((t) => !t.video?.hidden);
}

export function hasSceneOutput(scene: Scene) {
  return scene.items.some((i) => !i.hidden) || hasSceneMedia(scene);
}

// The folder watcher reports a library change for every scene write, including
// saving a copy of the previous live frame. Only these entries affect this draft.
export function previewRevision(scene: Scene, library: Library) {
  return JSON.stringify([
    scene.id ? library.scenes.find((s) => s.id === scene.id)?.revision : null,
    scene.master,
    scene.visualCues,
    scene.visualCueGroups,
    scene.audioGroups,
    scene.crossfadeMs,
    ...(scene.tracks ?? []).map((track) => {
      const clip = playbackClip(library, track.clipId);
      const cut = cutById(clip?.cuts, track.cutId);
      return [
        track,
        clip?.revision,
        clip?.status,
        cut?.revision,
        cut?.approved,
        cut?.status,
      ];
    }),
    ...[
      ...scene.items.filter((item) => !item.hidden),
      ...(scene.visualCues ?? []),
    ]
      .filter(
        (item) =>
          item.kind === "image" || ("recipe" in item && hasArtwork(item)),
      )
      .map((item) => {
        const media = library.media.find((m) => m.id === item.sourceId);
        return media && [media.id, media.revision, media.approved];
      }),
  ]);
}

// Most drag samples replace just one item. Compare the changed fields
// directly so large notes and handouts are never serialized per movement.
function sameLayer(a: SceneItem, b: SceneItem) {
  return (
    a === b ||
    (a.kind === b.kind &&
      (a.kind !== "countdown" || a.id === b.id) &&
      a.rect.every((value, i) => value === b.rect[i]) &&
      a.fit === b.fit &&
      !!a.compact === !!b.compact &&
      a.durationSeconds === b.durationSeconds &&
      a.countdownNumber === b.countdownNumber &&
      a.progress?.value === b.progress?.value &&
      a.progress?.total === b.progress?.total &&
      a.dice?.sides === b.dice?.sides &&
      a.dice?.values.length === b.dice?.values.length &&
      (!a.dice || a.dice.values.every((v, i) => v === b.dice?.values[i])) &&
      a.transparent === b.transparent &&
      a.style?.border === b.style?.border &&
      a.style?.placement === b.style?.placement &&
      a.style?.align === b.style?.align &&
      a.view?.zoom === b.view?.zoom &&
      a.view?.center[0] === b.view?.center[0] &&
      a.view?.center[1] === b.view?.center[1] &&
      sameDetails(a.annotations, b.annotations) &&
      (a.sourceId ?? null) === (b.sourceId ?? null) &&
      (a.text ?? null) === (b.text ?? null))
  );
}

function sameCanvas(a: Scene, b: Scene) {
  return a.canvas[0] === b.canvas[0] && a.canvas[1] === b.canvas[1];
}

// Mirror the host's timer handoff rule. It also accepts the final full
// frame when the pointer settled on exactly the last camera sample.
export function cameraOnly(before: Scene, after: Scene) {
  if (
    before.id !== after.id ||
    !sameCanvas(before, after) ||
    before.items.length !== after.items.length
  )
    return false;
  let hasMap = false;
  for (const [index, item] of before.items.entries()) {
    const next = after.items[index]!;
    const movable =
      (item.kind === "map" || item.kind === "battle") &&
      !item.hidden &&
      !item.locked;
    hasMap ||= movable;
    if (item === next) continue;
    if (
      item.id !== next.id ||
      item.hidden !== next.hidden ||
      item.locked !== next.locked ||
      item.frameLocked !== next.frameLocked ||
      !sameLayer(
        movable ? { ...item, view: next.view, fit: next.fit } : item,
        next,
      )
    )
      return false;
  }
  return hasMap;
}

function sameVideo(a?: VideoSettings | null, b?: VideoSettings | null) {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.rect.every((value, i) => value === b.rect[i]) &&
      a.fit === b.fit &&
      a.hidden === b.hidden &&
      (a.border ?? "none") === (b.border ?? "none") &&
      a.crop?.zoom === b.crop?.zoom &&
      a.crop?.x === b.crop?.x &&
      a.crop?.y === b.crop?.y &&
      a.posterMs === b.posterMs)
  );
}

function sameGroups(a: AudioGroup[] = [], b: AudioGroup[] = []) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((g, i) => {
        const other = b[i]!;
        return (
          g === other ||
          (g.id === other.id &&
            g.name === other.name &&
            g.mode === other.mode &&
            (g.level ?? 1) === (other.level ?? 1) &&
            !!g.repeat === !!other.repeat &&
            !!g.shuffle === !!other.shuffle &&
            !!g.continueOnShow === !!other.continueOnShow &&
            !!g.duckMusic === !!other.duckMusic)
        );
      }))
  );
}

export function sameMix(a: Scene, b: Scene) {
  if (
    !sameGroups(a.audioGroups, b.audioGroups) ||
    (a.master ?? 1) !== (b.master ?? 1) ||
    (a.crossfadeMs ?? 0) !== (b.crossfadeMs ?? 0)
  )
    return false;
  if (a.tracks === b.tracks) return true;
  const next = b.tracks ?? [];
  const tracks = a.tracks ?? [];
  return (
    tracks.length === next.length &&
    tracks.every((t, i) => {
      const s = next[i]!;
      return (
        t === s ||
        (t.id === s.id &&
          t.groupId === s.groupId &&
          t.loopGapMs?.[0] === s.loopGapMs?.[0] &&
          t.loopGapMs?.[1] === s.loopGapMs?.[1] &&
          t.cueEvent === s.cueEvent &&
          t.clipId === s.clipId &&
          t.cutId === s.cutId &&
          t.kind === s.kind &&
          t.name === s.name &&
          t.level === s.level &&
          t.pan === s.pan &&
          t.muted === s.muted &&
          t.loop === s.loop &&
          !!t.repeatUntilStopped === !!s.repeatUntilStopped &&
          t.manual === s.manual &&
          t.fadeInMs === s.fadeInMs &&
          t.fadeOutMs === s.fadeOutMs &&
          t.delayMs === s.delayMs &&
          (t.loopStartMs ?? 0) === (s.loopStartMs ?? 0) &&
          (t.loopEndMs ?? null) === (s.loopEndMs ?? null) &&
          !!t.overlap === !!s.overlap &&
          !!t.continueOnShow === !!s.continueOnShow &&
          t.lowerDuringCues === s.lowerDuringCues &&
          sameVideo(t.video ?? null, s.video ?? null) &&
          // The host compares track fields exactly when resuming a live edit.
          // Absent and "none" paint alike but are different saved tracks.
          t.video?.border === s.video?.border &&
          t.video?.locked === s.video?.locked &&
          !!t.video?.frameLocked === !!s.video?.frameLocked &&
          t.video?.rate === s.video?.rate &&
          t.video?.audio === s.video?.audio &&
          t.video?.end === s.video?.end)
      );
    })
  );
}

export function videoTracks(scene: Scene) {
  return (scene.tracks ?? []).filter(
    (t): t is SceneTrack & { video: VideoSettings } => !!t.video,
  );
}

export function visibleVideos(scene: Scene) {
  return videoTracks(scene).filter((t) => !t.video.hidden);
}

// Notes, layer locks, names and invisible items never trigger a live render.
export function samePicture(a: Scene, b: Scene) {
  if (a === b) return true;
  if (!sameCanvas(a, b)) return false;
  if (a.tracks !== b.tracks) {
    const videos = visibleVideos(b);
    let index = 0;
    for (const track of a.tracks ?? []) {
      if (!track.video || track.video.hidden) continue;
      const other = videos[index++];
      if (
        !other ||
        track.clipId !== other.clipId ||
        track.cutId !== other.cutId ||
        !sameVideo(track.video, other.video)
      )
        return false;
    }
    if (index !== videos.length) return false;
  }
  const visible = b.items.filter((item) => !item.hidden);
  let index = 0;
  for (const item of a.items) {
    if (item.hidden) continue;
    const other = visible[index++];
    if (!other || !sameLayer(item, other)) return false;
  }
  return index === visible.length;
}

function sameVisualCues(a: VisualCue[] = [], b: VisualCue[] = []) {
  return (
    a === b ||
    (a.length === b.length && a.every((cue, i) => sameVisualCue(cue, b[i]!)))
  );
}

function sameCueGroups(a: VisualCueGroup[] = [], b: VisualCueGroup[] = []) {
  return (
    a === b ||
    (a.length === b.length &&
      a.every((group, i) => {
        const other = b[i]!;
        return (
          group.id === other.id &&
          group.name === other.name &&
          group.mode === other.mode
        );
      }))
  );
}

/** Saved layout includes GM-only fields. Rust sends null for absent options. */
export function sameLayout(a: Scene, b?: Scene) {
  if (!b || !a.id || !a.revision || a.id !== b.id || a.revision !== b.revision)
    return false;
  return (
    a === b ||
    (a.version === b.version &&
      a.order === b.order &&
      a.name === b.name &&
      a.notes === b.notes &&
      sameCanvas(a, b) &&
      sameMix(a, b) &&
      sameVisualCues(a.visualCues, b.visualCues) &&
      sameCueGroups(a.visualCueGroups, b.visualCueGroups) &&
      a.items.length === b.items.length &&
      a.items.every((item, i) => {
        const other = b.items[i]!;
        return (
          item.id === other.id &&
          item.hidden === other.hidden &&
          item.locked === other.locked &&
          !!item.frameLocked === !!other.frameLocked &&
          sameLayer(item, other)
        );
      }))
  );
}

export function layout(rect: Rect) {
  const [left, top, width, height] = rect.map((v) => v * 100 + "%");
  return { left, top, width, height };
}

export type Draft = {
  scene: Scene;
  saved: Scene | null;
  past: Scene[];
  future: Scene[];
  burst?: { key: string; time: number };
};
export function openDraft(scene: Scene, saved: Scene | null = scene): Draft {
  return { scene, saved, past: [], future: [] };
}

export function editedScene(scene: Scene, patch: Partial<Scene>): Scene {
  return { ...scene, ...patch, version: sceneVersion };
}

// Coalesce pointer streams. Commits start a new history,
// so an undo can never reinstate an earlier file revision or a duplicate ID.
export function edit(
  draft: Draft,
  patch: Partial<Scene>,
  coalesce: boolean | string = false,
  time = performance.now(),
): Draft {
  const merge =
    typeof coalesce === "string"
      ? draft.burst?.key === coalesce && time - draft.burst.time <= 750
      : coalesce;
  return {
    ...draft,
    burst: typeof coalesce === "string" ? { key: coalesce, time } : undefined,
    scene: editedScene(draft.scene, patch),
    past:
      merge && draft.past.length
        ? draft.past
        : [...draft.past.slice(-79), draft.scene],
    future: [],
  };
}

export function undo(draft: Draft): Draft {
  const scene = draft.past.at(-1);
  return scene
    ? {
        ...draft,
        burst: undefined,
        scene,
        past: draft.past.slice(0, -1),
        future: [...draft.future, draft.scene],
      }
    : draft;
}

export function redo(draft: Draft): Draft {
  const scene = draft.future.at(-1);
  return scene
    ? {
        ...draft,
        burst: undefined,
        scene,
        past: [...draft.past, draft.scene],
        future: draft.future.slice(0, -1),
      }
    : draft;
}
