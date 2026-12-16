import {
  ChevronLeft,
  ChevronRight,
  Download,
  RotateCw,
  Search,
  Star,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { choice, field, icon } from "../scene-style";
import { effectSlot } from "../visual-presets";
import {
  category,
  filterTiles,
  sections,
  type EffectTile,
  type Section,
} from "./catalogue";
import { EffectStill } from "./EffectStill";
import type { EffectLibrary } from "./use-effect-library";

const pageSize = 18;
type Query = {
  section: Section;
  text: string;
  group: string;
  tag: string;
  page: number;
};
const all: Query = { section: "All", text: "", group: "", tag: "", page: 0 };
export function EffectResults({
  tiles,
  library,
  stars,
  pick,
  selected,
  version,
  star,
  exchange,
  disabled,
  initial = "All",
}: {
  tiles: EffectTile[];
  library: EffectLibrary;
  stars: Set<string>;
  pick: (tile: EffectTile) => void;
  selected?: string;
  version: number;
  star: (id: string) => void;
  exchange: (mode: "import" | "export") => void;
  disabled: boolean;
  initial?: Section;
}) {
  const [query, setQuery] = useState<Query>({ ...all, section: initial });
  const { text, section, group, tag } = query;
  const grid = useRef<HTMLDivElement>(null);
  const results = filterTiles(tiles, section, stars, text, group, tag);
  const pages = Math.ceil(results.length / pageSize);
  const page = Math.max(0, Math.min(query.page, pages - 1));
  const tags = useMemo(
    () =>
      [...new Set(tiles.flatMap((t) => t.tags))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [tiles],
  );
  const groups = useMemo(
    () => [...new Set(tiles.map((t) => category(t.kind)))],
    [tiles],
  );
  const update = (change: Partial<Query>) => {
    if (grid.current) grid.current.scrollTop = 0;
    setQuery({ ...query, page: 0, ...change });
  };
  const { index, enabled, warning } = library;
  const waiting = enabled && !index && !warning;
  const filtered = !!(text || group || tag);
  const privateSection =
    section !== "All" && section !== "Built-in" && section !== "From scenes";
  return (
    <>
      <div className="flex flex-col gap-3 px-4 pt-4 pb-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-36 flex-1 max-sm:basis-full">
            <Search
              size={16}
              aria-hidden
              className="absolute top-1/2 left-3 -translate-y-1/2 text-ink-400"
            />
            <input
              data-scene-focus
              type="search"
              aria-label="Search effects"
              className={field + " h-9 pr-7 pl-9"}
              value={text}
              placeholder="Search effects, tags or scenes…"
              onChange={(event) => update({ text: event.target.value })}
            />
            {text && (
              <button
                className={icon + " absolute top-1/2 right-1 -translate-y-1/2"}
                aria-label="Clear search"
                onClick={() => update({ text: "" })}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <select
            aria-label="Effect category"
            value={group}
            onChange={(e) => update({ group: e.target.value })}
            className={field + " h-9 w-auto! flex-1 text-xs! sm:max-w-32"}
          >
            <option value="">All categories</option>
            {groups.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
          <select
            aria-label="Effect tag"
            value={tag}
            onChange={(e) => update({ tag: e.target.value })}
            className={field + " h-9 w-auto! flex-1 text-xs! sm:max-w-28"}
          >
            <option value="">All tags</option>
            {tags.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </div>
        <nav aria-label="Effect sources" className="flex flex-wrap gap-1">
          {sections.map((name) => (
            <button
              key={name}
              className={
                choice +
                " min-h-8 rounded-full! border border-transparent aria-pressed:border-ember-500/40"
              }
              aria-pressed={section === name}
              onClick={() => update({ section: name })}
            >
              {name === "Favourites" && <Star size={12} />}
              {name}
            </button>
          ))}
        </nav>
        {section === "Packs" && (
          <div className="flex flex-wrap items-center gap-1">
            {index?.packs ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => exchange("import")}
                >
                  <Download size={14} />
                  Import pack
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => exchange("export")}
                >
                  <Upload size={14} />
                  Export effects
                </Button>
              </>
            ) : (
              !waiting && (
                <span className="text-xs text-ink-400">
                  Import and export are available on the campaign computer.
                </span>
              )
            )}
          </div>
        )}
        {warning && (
          <p role="alert" className="text-xs text-amber-200">
            {warning}{" "}
            <button className={choice} onClick={() => void library.reload()}>
              <RotateCw size={12} />
              Try again
            </button>
          </p>
        )}
        {!!index?.warnings.length && (
          <details className="max-h-24 overflow-auto text-xs text-amber-200">
            <summary className="cursor-pointer">
              {index.warnings.length} library warnings
            </summary>
            {index.warnings.map((message, i) => (
              <p className="break-words" key={i}>
                {message}
              </p>
            ))}
          </details>
        )}
      </div>
      <div
        ref={grid}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-2 [scrollbar-gutter:stable]"
        aria-label="Effect results"
        role="region"
      >
        {!results.length && (
          <div className="mx-auto flex h-full max-w-xs flex-col items-center justify-center gap-2 text-center text-sm text-ink-300">
            {!enabled && privateSection
              ? "Update or reconnect to the campaign host to use the effect library."
              : waiting
                ? "Loading effects…"
                : filtered
                  ? "No effects match your filters."
                  : section === "My effects"
                    ? "Choose a built-in effect and save a variation to see it here."
                    : section === "From scenes"
                      ? "Save a cue in another scene to reuse it here."
                      : section === "Favourites"
                        ? "Use the star on an effect to add it here."
                        : section === "Packs"
                          ? "Imported effects will appear here."
                          : "No archived effects."}
            {filtered && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => update({ ...all, section })}
              >
                Reset filters
              </Button>
            )}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2.5 min-[1040px]:grid-cols-3">
          {results.slice(page * pageSize, (page + 1) * pageSize).map((tile) => {
            const id = "id" in tile ? tile.id : undefined;
            const favourite = id && stars.has(id);
            const available = tile.minimum <= version;
            const label = tile.name + " · " + tile.subtitle;
            return (
              <div className="relative min-w-0" key={tile.key}>
                <button
                  data-effect-tile={tile.key}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={tile.key === selected}
                  disabled={disabled}
                  onClick={() => pick(tile)}
                  className="group block h-full w-full overflow-hidden rounded-lg border border-ink-700 bg-ink-900 text-left transition-colors hover:border-ink-400 focus-visible:outline-2 focus-visible:outline-ember-300 aria-pressed:border-ember-400 aria-pressed:bg-ember-500/10 aria-pressed:ring-1 aria-pressed:ring-ember-400"
                >
                  <span
                    className={
                      "relative block aspect-[2.1] overflow-hidden bg-ink-850 " +
                      (available ? "" : "opacity-50")
                    }
                  >
                    <EffectStill
                      kind={tile.kind}
                      color={tile.color}
                      swatches={tile.swatches}
                    />
                    <span className="absolute top-1.5 left-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">
                      {effectSlot(tile.kind)}
                    </span>
                  </span>
                  <span className="block space-y-0.5 px-2.5 py-2">
                    <span className="block truncate font-semibold text-ink-100 group-aria-pressed:text-ember-300">
                      {tile.name}
                    </span>
                    <span className="block truncate text-[11px] text-ink-400">
                      {available ? tile.subtitle : "Needs a newer host"}
                    </span>
                  </span>
                </button>
                {id && index?.favourites && section !== "Archived" && (
                  <button
                    type="button"
                    aria-label={
                      (favourite
                        ? "Remove from favourites · "
                        : "Favourite · ") + tile.name
                    }
                    aria-pressed={!!favourite}
                    onClick={() => star(id)}
                    disabled={disabled}
                    className="absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-full bg-black/50 text-white hover:bg-black/80 aria-pressed:text-ember-300"
                  >
                    <Star
                      size={15}
                      fill={favourite ? "currentColor" : "none"}
                    />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex min-h-11 items-center justify-between gap-2 border-t border-ink-800 px-4 text-xs text-ink-400">
        <span role="status">
          {results.length} {results.length === 1 ? "effect" : "effects"}
          {waiting ? " · Loading library…" : ""}
        </span>
        {pages > 1 && (
          <div className="flex items-center gap-2">
            <button
              className={icon}
              aria-label="Previous effects"
              disabled={!page}
              onClick={() => update({ page: page - 1 })}
            >
              <ChevronLeft size={16} />
            </button>
            {page + 1} / {pages}
            <button
              className={icon}
              aria-label="Next effects"
              disabled={page + 1 >= pages}
              onClick={() => update({ page: page + 1 })}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        )}
        <span className="max-sm:hidden">Sample artwork</span>
      </div>
    </>
  );
}
