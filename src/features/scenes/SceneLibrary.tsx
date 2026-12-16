import {
  Columns2,
  Files,
  Image,
  MoreHorizontal,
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
  visibleVideos,
  type Scene,
  type Sources,
  type Template,
} from "./model";
import { choice, field, icon } from "./scene-style";
import { MenuItem, SceneMenu } from "./SceneMenu";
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
    s.items.filter((i) => !i.hidden).length + visibleVideos(s).length;
  const contents =
    visible +
    " visible" +
    (s.tracks?.length
      ? " · " + s.tracks.length + (s.tracks.length === 1 ? " track" : " tracks")
      : "");
  return (
    <>
      {/* The narrow list keeps whole names; wider ones add the picture. */}
      <SceneThumbnail
        scene={s}
        revision={revision}
        size="hidden h-[22px] w-10 @min-[70rem]/scenes:flex"
      />
      <span className="min-w-0 flex-1" title={s.name + " · " + contents}>
        <span className="block truncate">{s.name}</span>
        {/* Only a state worth seeing earns a second line. */}
        {(onScreen || issue) && (
          <span className="mt-0.5 flex items-center gap-1 text-[11px] font-normal text-ink-300">
            {issue && (
              <TriangleAlert
                size={12}
                aria-label="Check references"
                className="shrink-0 text-amber-300"
              />
            )}
            {onScreen ? (
              <span className="truncate text-green-300">{onScreen}</span>
            ) : (
              <span className="truncate">{contents}</span>
            )}
          </span>
        )}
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
    loaded,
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
    <div className="flex h-full min-h-0 flex-col text-[13px]">
      <header className="space-y-2 p-3 pb-1.5">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              size={14}
              aria-hidden
              className="absolute top-1/2 left-2 -translate-y-1/2 text-ink-400"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-[30px] w-full min-w-0 rounded-[7px] border border-ink-700 bg-transparent pr-2 pl-[26px] text-[13px] text-ink-100 placeholder:text-ink-400 focus:border-ember-400 focus:outline-none"
              type="search"
              aria-label="Search scenes"
              placeholder="Scenes"
            />
          </div>
          <button
            type="button"
            aria-label="New scene"
            title="New scene"
            className="flex size-[30px] shrink-0 items-center justify-center rounded-[7px] bg-ember-500 text-ink-900 hover:bg-ember-400"
            onClick={create}
          >
            <Plus size={14} aria-hidden />
          </button>
        </div>
        {modern && (
          <select
            className="h-7 w-full min-w-0 rounded-[7px] border border-ink-700 bg-ink-950 px-1.5 text-xs text-ink-200 focus:border-ember-400"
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
        )}
      </header>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-auto px-3 pb-3">
        {warnings?.map((warning, i) => (
          <p key={i} className="mb-1 px-1 text-xs break-words text-amber-300">
            {warning}
          </p>
        ))}
        {!matches.length && (
          <p className="px-1 py-1 text-xs text-ink-400">
            {!loaded
              ? "Loading scenes…"
              : search
                ? "No matching scenes."
                : scenes.length
                  ? "No scenes in this collection."
                  : "No saved scenes yet. Choose + to prepare one."}
          </p>
        )}
        {matches.map((s) => (
          <div key={s.id} className="group/row relative flex items-center">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-[7px] py-1.5 pr-7 pl-1.5 text-left text-ink-200 hover:bg-ink-800 aria-pressed:bg-ember-500/15 aria-pressed:font-semibold aria-pressed:text-ember-300"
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
                className={
                  icon +
                  " absolute right-0.5 p-1 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-pressed:opacity-100"
                }
              >
                <Star
                  size={13}
                  fill={starred.has(s.id) ? "currentColor" : "none"}
                />
              </button>
            )}
          </div>
        ))}
      </div>
      <details
        onToggle={(event) => setSourcesOpen(event.currentTarget.open)}
        className="max-h-[45%] shrink-0 space-y-2 overflow-auto border-t border-ink-800 px-3 py-2 text-xs text-ink-300"
      >
        <summary className="cursor-pointer py-0.5 font-medium hover:text-ink-100">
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
      <div className="shrink-0 border-t border-ink-800 px-3 pt-2.5 pb-3">
        {/* Import and preparation progress stays in sight. */}
        <div className="-mt-2 mb-2 empty:hidden">
          <MediaButton open={pictures} />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="hidden h-[30px] shrink-0 items-center rounded-[7px] border border-ink-700 px-3 text-ink-100 hover:bg-ink-800 @min-[56rem]:inline-flex"
            onClick={run}
          >
            Run session
          </button>
          <SceneMenu
            label="Collections, media and more"
            align="start"
            className={icon + " ml-auto p-1"}
            trigger={<MoreHorizontal size={17} aria-hidden />}
          >
            <MenuItem onClick={pictures}>
              {canManageMedia() ? (
                <>
                  <Files size={14} aria-hidden /> Media ·{" "}
                  {media.length + (clips?.length ?? 0)}
                </>
              ) : (
                <>
                  <Image size={14} aria-hidden /> Pictures · {media.length}
                </>
              )}
            </MenuItem>
            {modern && (
              <MenuItem
                onClick={organise}
                title="Collections, templates and recently deleted"
              >
                <FolderOpen size={14} aria-hidden /> Organise scenes
              </MenuItem>
            )}
            <MenuItem onClick={() => void editor.refresh()}>
              <RefreshCw size={14} aria-hidden /> Refresh scenes
            </MenuItem>
          </SceneMenu>
        </div>
      </div>
    </div>
  );
}
