import catalogue from "../../../../src-tauri/visual-presets.json";
import type { EffectDrawing, ParticleSettings, VisualCue } from "@/lib/types";
import { editedScene, type Scene } from "../model";
import { itemId } from "../scene-id";
import {
  changePreset,
  effectSlot,
  visualCueVersion,
  visualPreset,
  visualPresets,
  type VisualKind,
} from "../visual-presets";
import {
  copyVisualCue,
  newVisualCue,
  nextName,
  maxVisualCues,
} from "../visual-cues";
import { cloneAppearance, hasArtwork, recipeFor } from "./recipes";

export type Appearance = Pick<
  VisualCue,
  | "kind"
  | "color"
  | "placement"
  | "center"
  | "radius"
  | "strength"
  | "flash"
  | "icon"
  | "recipe"
> & { durationMs?: number };
export type EffectRecord = {
  version: 1;
  id: string;
  name: string;
  tags: string[];
  archived: boolean;
  artworkId?: string;
  data: Appearance;
};
export type SavedEffect = { effect: EffectRecord; revision: string };
export type Swatch = [
  ParticleSettings["shape"] | Exclude<EffectDrawing["renderer"], "particles">,
  string,
];
export type Summary = Pick<
  EffectRecord,
  "id" | "name" | "tags" | "archived"
> & {
  kind: VisualKind;
  color: string;
  revision: string;
  minimum: number;
  artwork: boolean;
  pack: boolean;
  swatches?: Swatch[];
};
export type EffectIndex = {
  effects: Summary[];
  warnings: string[];
  packs: boolean;
  favourites?: string[];
  revision?: string | null;
};
export type PortableEffect = Pick<EffectRecord, "name" | "tags"> & {
  data: Omit<Appearance, "recipe"> & {
    recipe?: { version: number; layers: EffectDrawing[] };
  };
};
export type EffectPack = { version: 1; effects: PortableEffect[] };

// Mirrors the compact GM summary for built-ins and copies from scenes.
export function swatchesFor({
  recipe,
  color,
}: Pick<PortableEffect["data"], "recipe" | "color">): Swatch[] | undefined {
  return recipe?.layers
    .filter((layer) => !("hidden" in layer && layer.hidden))
    .map((layer) => [
      layer.renderer === "particles" ? layer.shape : layer.renderer,
      layer.color ?? color,
    ]);
}

type TileDetails = {
  key: string;
  swatches?: Swatch[];
  name: string;
  tags: string[];
  kind: VisualKind;
  color: string;
  minimum: number;
  subtitle: string;
};
export type EffectTile = TileDetails &
  (
    | { origin: "built-in"; id: string; variation?: PortableEffect }
    | { origin: "campaign"; id: string; summary: Summary }
    | { origin: "scene"; scene: Scene; cue: VisualCue }
    | { origin: "current"; cue: VisualCue }
    | { origin: "create" }
  );

export const sections = [
  "All",
  "Built-in",
  "My effects",
  "Favourites",
  "From scenes",
  "Packs",
  "Archived",
] as const;
export type Section = (typeof sections)[number];
const searchTags: Record<VisualKind, string[]> = {
  focus: ["ring", "attention"],
  title: ["text", "caption"],
  edge: ["alert", "symbol"],
  highlight: ["map", "pin", "route", "territory"],
  image: ["picture", "artwork"],
  portrait: ["character", "card"],
  rain: ["storm", "water"],
  mist: ["fog", "haze"],
  thunder: ["storm", "lightning"],
  waves: ["sea", "ocean", "water"],
  atmosphere: ["particles"],
};

export function category(kind: VisualKind) {
  const family = visualPreset(kind)?.family;
  if (kind === "atmosphere") return "Atmosphere";
  if (family === "weather") return "Weather";
  if (family === "card") return "Cards";
  if (family === "title") return "Text";
  return "Attention";
}

export function builtInTiles(
  variations: (PortableEffect & {
    id: string;
  })[] = catalogue.variations as (PortableEffect & { id: string })[],
): EffectTile[] {
  const base: EffectTile[] = visualPresets
    .filter((p) => p.kind !== "atmosphere")
    .map(({ kind, label, color, version }) => ({
      origin: "built-in",
      key: "built-in/" + kind,
      id: kind,
      kind,
      name: label,
      color,
      minimum: version,
      subtitle: "Built-in",
      tags: searchTags[kind],
    }));
  for (const variation of variations) {
    const { id, name, tags, data } = variation;
    const minimum = data.recipe
      ? 8 + data.recipe.version
      : visualCueVersion(data as VisualCue);
    base.push({
      origin: "built-in",
      key: "built-in/" + id,
      id,
      kind: data.kind,
      name,
      tags,
      color: data.color,
      swatches: swatchesFor(data),
      minimum,
      subtitle: "Built-in",
      variation,
    });
  }
  return base;
}
export const builtIns = builtInTiles();

export function campaignTile(summary: Summary): EffectTile {
  return {
    origin: "campaign",
    key: "campaign/" + summary.id,
    summary,
    ...summary,
    subtitle: summary.pack ? "Pack" : "My effects",
  };
}

export function currentTile(cue: VisualCue): EffectTile {
  return {
    origin: "current",
    key: "current",
    cue,
    name: cue.name,
    tags: [],
    kind: cue.kind,
    color: cue.color,
    swatches: swatchesFor(cue),
    minimum: visualCueVersion(cue),
    subtitle: "Current cue",
  };
}

export function sceneTiles(scenes: Scene[], destination: Scene): EffectTile[] {
  return scenes
    .filter((s) => s.id !== destination.id)
    .flatMap((scene) =>
      (scene.visualCues ?? []).map((cue) => ({
        origin: "scene" as const,
        key: scene.id + "/" + cue.id,
        scene,
        cue,
        name: cue.name,
        tags: [],
        kind: cue.kind,
        color: cue.color,
        swatches: swatchesFor(cue),
        minimum: visualCueVersion(cue),
        subtitle: scene.name,
      })),
    );
}

export function filterTiles(
  tiles: EffectTile[],
  section: Section,
  stars: Set<string>,
  query: string,
  group: string,
  tag: string,
) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return tiles.filter((tile) => {
    const mine = tile.origin === "campaign";
    const archived = mine && tile.summary.archived;
    if (
      archived !== (section === "Archived") ||
      (section === "Built-in" && tile.origin !== "built-in") ||
      (section === "My effects" && !mine) ||
      (section === "Packs" && !(mine && tile.summary.pack)) ||
      (section === "From scenes" && tile.origin !== "scene") ||
      (section === "Favourites" && (!("id" in tile) || !stars.has(tile.id))) ||
      (group && category(tile.kind) !== group) ||
      (tag && !tile.tags.includes(tag))
    )
      return false;
    const index = [
      tile.name,
      tile.subtitle,
      tile.kind,
      visualPreset(tile.kind)?.label,
      category(tile.kind),
      effectSlot(tile.kind),
      ...(tile.swatches?.map(([symbol]) => symbol) ?? []),
      ...tile.tags,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => index.includes(term));
  });
}

export function appearance(cue: VisualCue): Appearance {
  const {
    kind,
    color,
    durationMs,
    center,
    placement,
    radius,
    icon,
    strength,
    flash,
    recipe,
  } = cloneAppearance(cue);
  return {
    kind,
    color,
    durationMs,
    center,
    placement,
    radius,
    icon,
    strength,
    flash,
    recipe,
  };
}

export function recordFrom(
  cue: VisualCue,
  name: string,
  tags: string[],
  previous?: EffectRecord,
): EffectRecord {
  return {
    version: 1,
    id: previous?.id ?? "",
    archived: previous?.archived ?? false,
    name: name.trim(),
    tags,
    data: appearance(cue),
    artworkId: hasArtwork(cue) ? cue.sourceId : undefined,
  };
}

// Appearance is the only portable part. A replacement owns its original
// button and timing, plus any destination content the new style can use.
export function instantiate(
  tile: EffectTile,
  scene: Scene,
  current?: VisualCue,
  saved?: SavedEffect,
): VisualCue {
  if (tile.origin === "current") return cloneAppearance(tile.cue);
  let cue: VisualCue;
  if (tile.origin === "scene")
    cue = copyVisualCue(tile.cue, "import", scene.visualCues, scene);
  else {
    const fresh = changePreset(newVisualCue(scene.visualCues), tile.kind);
    const variation =
      tile.origin === "built-in" ? tile.variation?.data : undefined;
    const appearances = saved?.effect.data;
    const recipe = variation?.recipe
      ? recipeFor(
          variation.recipe.layers.map((layer) => ({ ...layer, id: itemId() })),
        )
      : (appearances?.recipe ?? fresh.recipe);
    cue = cloneAppearance({
      ...fresh,
      ...variation,
      ...appearances,
      recipe,
      durationMs:
        appearances?.durationMs ?? variation?.durationMs ?? fresh.durationMs,
      name:
        tile.origin === "built-in" && !variation
          ? fresh.name
          : nextName(scene.visualCues ?? [], tile.name, true),
      sourceId: saved?.effect.artworkId,
    });
  }
  if (!current) {
    const group = scene.visualCueGroups?.at(-1);
    return group ? { ...cue, groupId: group.id } : cue;
  }
  const sameKind = current.kind === cue.kind;
  const keepSource =
    sameKind &&
    (visualPreset(cue.kind)?.usesSource || hasArtwork(cue)) &&
    !cue.sourceId;
  return {
    ...cue,
    id: current.id,
    groupId: current.groupId,
    name: current.name,
    durationMs: current.durationMs,
    trackId: current.trackId,
    cueEvent:
      visualPreset(cue.kind)?.usesSource || cue.recipe
        ? undefined
        : current.cueEvent,
    ...(sameKind &&
      cue.kind === "title" &&
      !cue.text && { text: current.text }),
    ...(keepSource && {
      sourceId: current.sourceId,
      layerId: current.layerId,
      featureId: current.featureId,
    }),
  };
}

export function lostBindings(current: VisualCue | undefined, next: VisualCue) {
  if (!current) return [];
  const lost: string[] = [];
  if (current.cueEvent && !next.cueEvent) lost.push("automatic trigger");
  if (current.text && current.text !== next.text) lost.push("player text");
  if (
    current.sourceId &&
    (current.sourceId !== next.sourceId ||
      current.layerId !== next.layerId ||
      current.featureId !== next.featureId)
  ) {
    lost.push(current.kind === "highlight" ? "map detail" : "artwork link");
  }
  return lost;
}

export function candidateScene(
  scene: Scene,
  cue: VisualCue,
  replacing?: VisualCue,
) {
  const cues = scene.visualCues ?? [];
  // At capacity, keep a free slot in this temporary copy for private
  // projection. The original scene remains untouched and Add stays disabled.
  const visualCues = replacing
    ? cues.map((c) => (c.id === replacing.id ? cue : c))
    : [...cues.slice(0, maxVisualCues - 1), cue];
  const next = editedScene(scene, { visualCues });
  return { ...next, version: Math.max(scene.version, next.version) };
}

export function editedTags(tags: string) {
  return tags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}
