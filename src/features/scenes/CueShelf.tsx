import { LibraryBig, Plus, Sparkles } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ListDrop } from "@/components/use-list-drag";
import { errorMessage } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import type { Selection } from "./effects/EffectDetails";
import {
  builtIns,
  campaignTile,
  filterTiles,
  instantiate,
  type EffectTile,
} from "./effects/catalogue";
import { EffectStill } from "./effects/EffectStill";
import { useEffectLibrary } from "./effects/use-effect-library";
import type { Scene } from "./model";
import { choice, field } from "./scene-style";
import { maxVisualCues, nextName } from "./visual-cues";
import { isWeather } from "./visual-presets";

export type DropEffect = (key: string, to: ListDrop) => void;
const presets = [...builtIns].sort(
  (a, b) => Number(isWeather(b.kind)) - Number(isWeather(a.kind)),
);

export function CueShelf({
  scene,
  enabled,
  version,
  groupId,
  target,
  browse,
  insert,
  drop: dropRef,
}: {
  scene: Scene;
  enabled: boolean;
  version: number;
  groupId?: string;
  target: (id: string) => void;
  browse: (groupId?: string, create?: boolean) => void;
  insert: (selection: Selection, to: ListDrop) => void;
  drop: RefObject<DropEffect | undefined>;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const store = useEffectLibrary(campaignId, enabled && !!campaignId);
  const [query, search] = useState("");
  const [count, limit] = useState(24);
  const [error, report] = useState("");
  const [reading, read] = useState("");
  const pending = useRef<symbol | undefined>(undefined);
  const stars = new Set(store.index?.favourites);
  const tiles = filterTiles(
    [...presets, ...(store.index?.effects ?? []).map(campaignTile)],
    "All",
    stars,
    query,
    "",
    "",
  );
  tiles.sort(
    (a, b) =>
      Number("id" in b && stars.has(b.id)) -
      Number("id" in a && stars.has(a.id)),
  );
  const full = (scene.visualCues?.length ?? 0) >= maxVisualCues;
  useLayoutEffect(
    () => () => {
      pending.current = undefined;
    },
    [scene, enabled, campaignId],
  );
  async function add(tile: EffectTile, to: ListDrop) {
    if (full || reading || tile.minimum > version) return;
    report("");
    const token = Symbol();
    pending.current = token;
    try {
      if (tile.origin === "campaign") read(tile.key);
      const saved =
        tile.origin === "campaign" ? await store.read(tile.summary) : undefined;
      if (saved) await store.verify(scene, tile);
      if (pending.current !== token) return;
      const cue = instantiate(tile, scene, undefined, saved);
      insert(
        {
          tile,
          saved,
          initial: {
            ...cue,
            name: nextName(scene.visualCues ?? [], tile.name, true),
          },
        },
        to,
      );
    } catch (e) {
      if (pending.current === token) {
        report(errorMessage(e));
        void store.reload();
      }
    } finally {
      if (pending.current === token) pending.current = undefined;
      read("");
    }
  }
  useLayoutEffect(() => {
    dropRef.current = (key, to) => {
      const tile = tiles.find((t) => t.key === key);
      if (tile) void add(tile, to);
    };
    return () => {
      dropRef.current = undefined;
    };
  });
  return (
    <div className="space-y-2.5 px-3 pb-4">
      <div className="flex flex-wrap justify-between gap-1">
        <button
          className={choice + " border border-ink-700"}
          disabled={!!reading}
          onClick={() => browse(groupId)}
        >
          <LibraryBig size={15} /> Browse effects
        </button>
        {store.enabled && (
          <button
            className={choice + " text-ember-300"}
            disabled={!!reading}
            onClick={() => browse(groupId, true)}
          >
            <Sparkles size={14} /> Create effect
          </button>
        )}
      </div>
      {!!scene.visualCueGroups?.length && (
        <label className="flex items-center gap-2 whitespace-nowrap text-ink-300">
          Add to
          <select
            className={field}
            value={groupId}
            onChange={(e) => target(e.target.value)}
          >
            {scene.visualCueGroups.map((g) => (
              <option value={g.id} key={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <input
        type="search"
        aria-label="Find effects"
        placeholder="Find effects…"
        className={field}
        value={query}
        onChange={(e) => {
          search(e.target.value);
          limit(24);
        }}
      />
      {(error || store.warning) && (
        <p role="alert" className="text-amber-300">
          {error || store.warning}
        </p>
      )}
      {full ? (
        <p className="text-amber-300">
          12 cue limit reached. Open a cue to replace it.
        </p>
      ) : (
        <p className="text-ink-400">
          {reading
            ? "Loading effect…"
            : tiles.length
              ? "Drag to a row or tap to add."
              : "No matching effects."}
        </p>
      )}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.4rem),1fr))] gap-1.5">
        {tiles.slice(0, count).map((t) => (
          <button
            key={t.key}
            data-drag-source={t.key}
            className="flex min-h-12 min-w-0 select-none items-center gap-1.5 rounded-md border border-ink-700 bg-ink-950 p-1.5 text-left enabled:cursor-grab enabled:hover:border-ember-400 disabled:opacity-50"
            aria-label={"Add " + t.name + " · " + t.subtitle}
            title={t.name + " · " + t.subtitle}
            disabled={full || !!reading || t.minimum > version}
            onClick={() => void add(t, { groupId })}
          >
            <span className="relative h-8 w-10 shrink-0 overflow-hidden rounded">
              <EffectStill
                kind={t.kind}
                color={t.color}
                swatches={t.swatches}
              />
            </span>
            <span className="min-w-0 flex-1 break-words">
              {t.name}
              {t.origin === "campaign" && (
                <span className="block text-[11px] text-ink-400">
                  {t.subtitle}
                </span>
              )}
            </span>
            <Plus size={13} className="shrink-0 text-ember-300" aria-hidden />
          </button>
        ))}
      </div>
      {tiles.length > count && (
        <button className={choice} onClick={() => limit(count + 24)}>
          More effects
        </button>
      )}
    </div>
  );
}
