import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Image,
  Layers,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Square,
  SquareDashed,
  TriangleAlert,
} from "lucide-react";
import { memo, useState } from "react";

import { Button } from "@/components/Button";

import {
  describe,
  labels,
  layout,
  maxItems,
  newScene,
  sourceType,
  type Scene,
  type Sources,
  type Template,
} from "./model";
import { choice, field, icon, title } from "./scene-style";
import { SceneDialog } from "./SceneDialog";
import type { useScenes } from "./use-scenes";

export function NewScene({
  order,
  create,
  close,
}: {
  order: number;
  create: (scene: Scene) => void;
  close: () => void;
}) {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<Template>("blank");
  const [portrait, setPortrait] = useState(false);
  return (
    <SceneDialog title="New scene" close={close}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          create({
            ...newScene(template, name.trim(), order),
            canvas: portrait ? [9, 16] : [16, 9],
          });
        }}
      >
        <label className="block space-y-1.5">
          <span>Scene name · GM only</span>
          <input
            className={field}
            placeholder="The Lantern Inn"
            value={name}
            data-scene-focus
            required
            maxLength={160}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["blank", "Blank", SquareDashed],
              ["full", "Full screen", Square],
              ["side", "Map + side panel", PanelRight],
              ["split", "Split view", Columns2],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              className={
                choice +
                " flex-col border border-ink-700 py-3 aria-pressed:border-ember-400"
              }
              aria-pressed={template === id}
              onClick={() => setTemplate(id)}
            >
              <Icon size={24} strokeWidth={1.5} />
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={choice}
            aria-pressed={!portrait}
            onClick={() => setPortrait(false)}
          >
            Landscape · 16∶9
          </button>
          <button
            type="button"
            className={choice}
            aria-pressed={portrait}
            onClick={() => setPortrait(true)}
          >
            Portrait · 9∶16
          </button>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            Prepare scene
          </Button>
        </div>
      </form>
    </SceneDialog>
  );
}

const colors = {
  map: "bg-emerald-500/35",
  image: "bg-ember-500/35",
  text: "bg-ink-300/65",
  handout: "bg-amber-500/40",
  portrait: "bg-indigo-400/45",
};

function Thumbnail({ scene }: { scene: Scene }) {
  const [w, h] = scene.canvas;
  return (
    <div className="flex h-9 w-14 shrink-0 items-center justify-center">
      <div
        className="relative rounded-sm bg-ink-950 ring-1 ring-ink-700"
        style={{ aspectRatio: w + "/" + h, width: Math.min(56, (36 * w) / h) }}
      >
        {scene.items.map((item) =>
          item.hidden ? null : (
            <div
              key={item.id}
              className={"absolute border border-ink-900 " + colors[item.kind]}
              style={layout(item.rect)}
            />
          ),
        )}
      </div>
    </div>
  );
}

// A drag changes the working copy, not the saved thumbnails or their source checks.
const SceneSummary = memo(function SceneSummary({
  scene: s,
  sources,
  onScreen,
}: {
  scene: Scene;
  sources: Sources;
  onScreen: boolean;
}) {
  const issue = s.items.some((item) => describe(item, sources).warning);
  const visible = s.items.filter((i) => !i.hidden).length;
  return (
    <>
      <Thumbnail scene={s} />
      <span className="min-w-0">
        <span title={s.name} className="block truncate font-medium">
          {s.name}
        </span>
        <span className="mt-1 flex items-center gap-1 text-[11px] text-ink-300">
          {issue && (
            <TriangleAlert
              size={12}
              aria-label="Check references"
              className="text-amber-300"
            />
          )}
          {onScreen ? (
            <span className="text-green-300">On screen</span>
          ) : (
            visible + " visible"
          )}
        </span>
      </span>
    </>
  );
});

export function SceneLibrary({
  editor,
  live,
  sources,
  create,
  open,
  pictures,
  insert,
  drag,
}: {
  editor: ReturnType<typeof useScenes>;
  live: string[];
  sources: Sources;
  create: () => void;
  open: (scene: Scene) => void;
  pictures: () => void;
  insert: (kind: keyof Sources, id: string) => void;
  drag: (source?: [keyof Sources, string]) => void;
}) {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<keyof Sources>("map");
  const [query, setQuery] = useState("");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const {
    scene,
    library: { scenes, warnings, media },
    index,
    loaded,
    saved,
  } = editor;
  const needle = search.trim().toLowerCase();
  const matches = needle
    ? scenes.filter((s) => s.name.toLowerCase().includes(needle))
    : scenes;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="space-y-3 p-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Layers className="text-ember-400" size={17} />
          Scenes
          <button
            type="button"
            className={icon + " ml-auto"}
            onClick={() => void editor.refresh()}
            aria-label="Refresh scenes"
            title="Refresh scenes"
          >
            <RefreshCw size={14} />
          </button>
        </h2>
        <Button className="w-full justify-center" size="sm" onClick={create}>
          <Plus size={14} />
          New scene
        </Button>
        <div className="relative">
          <Search
            size={14}
            className="absolute left-2 top-1/2 -translate-y-1/2 text-ink-400"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={field + " pl-7"}
            type="search"
            aria-label="Search scenes"
            placeholder="Search scenes"
          />
        </div>
      </header>
      <div className="min-h-0 flex-1 space-y-1 overflow-auto px-2 pb-3">
        {warnings?.map((warning, i) => (
          <p key={i} className="mb-1 break-words px-1 text-xs text-amber-300">
            {warning}
          </p>
        ))}
        {!matches.length && (
          <p className="px-1 text-xs text-ink-400">
            {!loaded
              ? "Loading scenes…"
              : search
                ? "No matching scenes."
                : "Saved scenes appear here in play order."}
          </p>
        )}
        {matches.map((s) => (
          <button
            type="button"
            key={s.id}
            className="flex w-full items-center gap-2 rounded-md p-2 text-left text-xs text-ink-200 hover:bg-ink-800 aria-pressed:bg-ember-500/15 aria-pressed:text-ember-300"
            aria-pressed={scene.id === s.id}
            onClick={() => open(s)}
          >
            <SceneSummary
              scene={s}
              sources={sources}
              onScreen={live.includes(s.id)}
            />
          </button>
        ))}
      </div>
      <details
        onToggle={(event) => setSourcesOpen(event.currentTarget.open)}
        className="max-h-[45%] shrink-0 space-y-2 overflow-auto border-t border-ink-800 p-3 text-xs text-ink-300"
      >
        <summary className="cursor-pointer font-medium">
          Campaign sources
        </summary>
        <select
          className={field}
          aria-label="Source type"
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as keyof Sources);
            setQuery("");
          }}
        >
          {(Object.keys(sources) as (keyof Sources)[]).map((k) => (
            <option key={k} value={k}>
              {labels[k]}
            </option>
          ))}
        </select>
        <input
          type="search"
          className={field}
          aria-label="Search campaign sources"
          placeholder="Search sources"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <p className="text-ink-400">Click or drag onto the canvas.</p>
        {sourcesOpen &&
          sources[kind]
            .filter((s) =>
              s.name.toLowerCase().includes(query.trim().toLowerCase()),
            )
            .map((source) => (
              <button
                type="button"
                key={source.id}
                disabled={scene.items.length >= maxItems}
                className="flex w-full cursor-grab items-center gap-2 rounded border border-ink-700 px-2 py-1.5 hover:bg-ink-800 disabled:opacity-40"
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "copy";
                  event.dataTransfer.setData(sourceType, "source");
                  drag([kind, source.id]);
                }}
                onDragEnd={() => drag()}
                onClick={() => insert(kind, source.id)}
              >
                <span className="min-w-0 flex-1 truncate text-left">
                  {source.name}
                </span>
                {!source.available && (
                  <span className="text-amber-300">Private</span>
                )}
              </button>
            ))}
      </details>
      <div className="shrink-0 space-y-2 border-t border-ink-800 p-3">
        {index >= 0 && (
          <div className="flex items-center gap-1">
            <span className={title + " flex-1"}>Play order · {index + 1}</span>
            <button
              className={icon}
              disabled={!saved || index === 0}
              aria-label="Move scene earlier"
              title={
                saved ? "Move scene earlier" : "Save first to change play order"
              }
              onClick={() => editor.reorder(-1)}
            >
              <ArrowUp size={15} />
            </button>
            <button
              className={icon}
              disabled={!saved || index === scenes.length - 1}
              aria-label="Move scene later"
              title={
                saved ? "Move scene later" : "Save first to change play order"
              }
              onClick={() => editor.reorder(1)}
            >
              <ArrowDown size={15} />
            </button>
          </div>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="w-full justify-center border border-ink-700"
          onClick={pictures}
        >
          <Image size={14} />
          Pictures · {media.length}
        </Button>
      </div>
    </div>
  );
}
