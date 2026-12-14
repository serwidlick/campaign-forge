import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Image,
  Layers,
  ListMusic,
  Star,
  FolderOpen,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Square,
  SquareDashed,
  TriangleAlert,
  UserRound,
  Video,
} from "lucide-react";
import { memo, useMemo, useState } from "react";

import { Button } from "@/components/Button";
import { canManageMedia } from "@/lib/tauri";

import {
  describe,
  labels,
  newScene,
  searchByName,
  sourceType,
  type Scene,
  type Sources,
  type Template,
} from "./model";
import { choice, field, icon, title } from "./scene-style";
import { onScreens, type DisplayRow } from "./display-status";
import {
  instantiate,
  record,
  recordsOf,
  toggleMember,
  type RecordOf,
} from "./records";
import { SceneThumbnail } from "./SceneThumbnail";
import { MediaButton } from "./MediaJobStatus";
import type { RenderMedia } from "./MediaLibrary";
import { SceneDialog } from "./SceneDialog";
import { availableTakes, cutLabel, newTrack } from "./media-model";
import type { Library } from "./model";
import type { useScenes } from "./use-scenes";

export function NewScene({
  order,
  templates = [],
  modern,
  library,
  media,
  create,
  close,
}: {
  order: number;
  templates?: RecordOf<"template">[];
  modern?: boolean;
  library: Library;
  media: RenderMedia;
  create: (scene: Scene) => void;
  close: () => void;
}) {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState<Template | "video">("blank");
  const [cutId, setCutId] = useState("");
  const videos = availableTakes(library, true);
  const selected = videos.find(({ cut }) => cut.id === cutId);
  const [customId, setCustomId] = useState("");
  const custom = templates.find((t) => t.id === customId);
  const [portrait, setPortrait] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  if (mediaOpen)
    return media({
      close: () => setMediaOpen(false),
      picker: {
        video: true,
        label: "Use video",
        choose: ({ cut }) => {
          setCutId(cut.id);
          setMediaOpen(false);
        },
      },
    });
  return (
    <SceneDialog title="New scene" close={close}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (custom) {
            create(instantiate(custom, name.trim(), order));
            return;
          }
          if (template === "video") {
            if (selected)
              create({
                ...newScene("blank", name.trim(), order, portrait),
                version: 3,
                tracks: [newTrack(selected, "video")],
              });
            return;
          }
          create(newScene(template, name.trim(), order, portrait));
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
              ["introduction", "Character introduction", UserRound],
              ["video", "Video", Video],
            ] as const
          )
            .filter(([id]) => id !== "introduction" || modern)
            .filter(
              ([id]) =>
                id !== "video" ||
                ((library.sceneVersion ?? 1) >= 3 && canManageMedia()),
            )
            .map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                className={
                  choice +
                  " flex-col border border-ink-700 py-3 aria-pressed:border-ember-400"
                }
                aria-pressed={!custom && template === id}
                onClick={() => {
                  setCustomId("");
                  setTemplate(id);
                }}
              >
                <Icon size={24} strokeWidth={1.5} />
                {label}
              </button>
            ))}
        </div>
        {template === "video" && !custom && (
          <div className="flex flex-wrap items-end gap-2">
            {videos.length ? (
              <label className="block min-w-40 flex-1 space-y-1">
                <span>Scene video</span>
                <select
                  className={field}
                  required
                  value={selected?.cut.id ?? ""}
                  onChange={(e) => setCutId(e.target.value)}
                >
                  <option value="">Choose a playback copy</option>
                  {videos.map(({ clip, cut }) => (
                    <option key={cut.id} value={cut.id}>
                      {clip.name} · {cutLabel(cut, clip.durationMs)}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="flex-1 self-center text-xs text-ink-300">
                Prepare a video in Media to use it here.
              </p>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-8 border border-ink-700"
              onClick={() => setMediaOpen(true)}
            >
              Open Media
            </Button>
          </div>
        )}
        {templates.length > 0 && (
          <label className="block">
            Saved template
            <select
              className={field}
              value={customId}
              onChange={(e) => setCustomId(e.target.value)}
            >
              <option value="">Use selected layout above</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} · {t.data.slots.length} slots
                </option>
              ))}
            </select>
          </label>
        )}
        <div className={custom ? "hidden" : "flex flex-wrap gap-2"}>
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
          <Button
            type="submit"
            disabled={
              !name.trim() || (!custom && template === "video" && !selected)
            }
          >
            Prepare scene
          </Button>
        </div>
      </form>
    </SceneDialog>
  );
}

// A drag changes the working copy, not the saved thumbnails or their source checks.
const SceneSummary = memo(function SceneSummary({
  scene: s,
  revision,
  sources,
  onScreen,
}: {
  scene: Scene;
  revision: number;
  sources: Sources;
  onScreen: string;
}) {
  const issue = s.items.some(
    (item) => !item.hidden && describe(item, sources).warning,
  );
  const visible =
    s.items.filter((i) => !i.hidden).length +
    Number(!!s.tracks?.some((t) => t.video && !t.video.hidden));
  return (
    <>
      <SceneThumbnail scene={s} revision={revision} />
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
            <span className="text-green-300">{onScreen}</span>
          ) : (
            visible +
            " visible" +
            (s.tracks?.length
              ? " · " +
                s.tracks.length +
                (s.tracks.length === 1 ? " track" : " tracks")
              : "")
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
  organise,
  run,
  insert,
  drag,
}: {
  editor: ReturnType<typeof useScenes>;
  live: DisplayRow[];
  sources: Sources;
  create: () => void;
  open: (scene: Scene) => void;
  pictures: () => void;
  organise: () => void;
  run: () => void;
  insert: (kind: keyof Sources, id: string) => void;
  drag: (source?: [keyof Sources, string]) => void;
}) {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<keyof Sources>("map");
  const [query, setQuery] = useState("");
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const {
    scene,
    library: { scenes, warnings, media, clips },
    index,
    loaded,
    saved,
  } = editor;
  const [filter, setFilter] = useState("");
  const modern = (editor.library.sceneVersion ?? 1) >= 2;
  const { groups, favourites, starred } = useMemo(() => {
    const groups = recordsOf(editor.library.records, "collection");
    const favourites =
      groups.find((g) => g.data.favourites) ??
      record("Favourites", {
        kind: "collection",
        favourites: true,
        scenes: [] as string[],
      });
    return { groups, favourites, starred: new Set(favourites.data.scenes) };
  }, [editor.library.records]);
  const matches = useMemo(() => {
    const group = groups.find((g) => g.id === filter);
    const ids =
      filter === "stars" ? starred : group && new Set(group.data.scenes);
    const results = searchByName(scenes, search);
    return ids ? results.filter((s) => ids.has(s.id)) : results;
  }, [scenes, search, filter, starred, groups]);
  const matchingSources = useMemo(
    () => (sourcesOpen ? searchByName(sources[kind], query) : []),
    [kind, query, sources, sourcesOpen],
  );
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
        <Button
          className="hidden w-full justify-center border border-ink-700 @min-[56rem]:inline-flex"
          size="sm"
          variant="ghost"
          onClick={run}
        >
          <ListMusic size={14} /> Run session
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
        {modern && (
          <div className="flex items-center gap-1">
            <select
              className={field}
              aria-label="Filter collections"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">All scenes</option>
              <option value="stars">Favourites</option>
              {groups
                .filter((g) => !g.data.favourites)
                .map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
            </select>
            <button
              type="button"
              className={icon}
              title="Collections, templates and recently deleted"
              aria-label="Organise scenes"
              onClick={organise}
            >
              <FolderOpen size={17} />
            </button>
          </div>
        )}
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
          <div key={s.id} className="flex items-center gap-1">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-2 text-left text-xs text-ink-200 hover:bg-ink-800 aria-pressed:bg-ember-500/15 aria-pressed:text-ember-300"
              aria-pressed={scene.id === s.id}
              onClick={() => open(s)}
            >
              <SceneSummary
                scene={s}
                revision={editor.thumbnailVersion}
                sources={sources}
                onScreen={onScreens(live, s.id)}
              />
            </button>
            {modern && (
              <button
                type="button"
                aria-label={"Favourite " + s.name}
                aria-pressed={starred.has(s.id)}
                title="Favourite scene"
                onClick={() =>
                  void editor.saveRecord(toggleMember(favourites, s.id))
                }
                className={icon + " aria-pressed:text-ember-300"}
              >
                <Star
                  size={14}
                  fill={starred.has(s.id) ? "currentColor" : "none"}
                />
              </button>
            )}
          </div>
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
          {(Object.keys(sources) as (keyof Sources)[])
            .filter(
              (k) =>
                k !== "initiative" || (editor.library.sceneVersion ?? 1) >= 2,
            )
            .map((k) => (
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
        {matchingSources.map((source) => (
          <button
            type="button"
            key={source.id}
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
        {canManageMedia() ? (
          <MediaButton
            count={media.length + (clips?.length ?? 0)}
            open={pictures}
          />
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="w-full justify-center border border-ink-700"
            onClick={pictures}
          >
            <Image size={14} /> Pictures · {media.length}
          </Button>
        )}
      </div>
    </div>
  );
}
