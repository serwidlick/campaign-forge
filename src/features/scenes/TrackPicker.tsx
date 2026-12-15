import { Film, FolderOpen, Music2, Plus, Search } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/Button";
import {
  availableTakes,
  canPrepareClip,
  cutLabel,
  kinds,
  newTrack,
  replaceTake,
  type Take,
} from "./media-model";
import type { RenderMedia } from "./MediaLibrary";
import {
  searchByName,
  type AudioGroup,
  type Library,
  type SceneTrack,
} from "./model";
import { SceneDialog } from "./SceneDialog";
import { choice, field } from "./scene-style";

const audioKinds = ["music", "ambience", "dialogue", "effect"] as const;
export type AudioKind = (typeof audioKinds)[number];

function useRecordings({ clips }: Library, video: boolean) {
  const [query, setQuery] = useState("");
  return useMemo(() => {
    const matches = searchByName(clips ?? [], query);
    const takes = availableTakes({ clips: matches }, video);
    // Private originals can be found by name, but only Media can enable them.
    const ready = new Set(takes.map(({ clip }) => clip.id));
    const originals = query.trim()
      ? matches.filter(
          (clip) => !ready.has(clip.id) && canPrepareClip(clip, video),
        )
      : [];
    const first = query.trim()
      ? (takes[0]?.clip.id ?? originals[0]?.id)
      : undefined;
    return { takes, originals, first, video, query, setQuery };
  }, [clips, query, video]);
}

function RecordingList({
  recordings: { takes, originals, query, video },
  choose,
  media,
  replace,
  addAs,
  disabled,
}: {
  recordings: ReturnType<typeof useRecordings>;
  choose: (take: Take) => void;
  media: (id: string) => void;
  replace?: SceneTrack;
  addAs?: AudioKind;
  disabled?: boolean;
}) {
  return (
    <>
      {takes.map((take) => {
        const label =
          (!video && take.cut.video ? "Video sound · " : "") +
          cutLabel(take.cut, take.clip.durationMs);
        const action = addAs
          ? "Add " + take.clip.name + " as " + kinds[addAs]
          : take.clip.name;
        const Icon = take.cut.video ? Film : Music2;
        return (
          <button
            key={take.clip.id + ":" + take.cut.id}
            type="button"
            className="group flex w-full min-w-0 items-center gap-2 border-b border-ink-800 px-3 py-2 text-left last:border-0 enabled:hover:bg-ink-800 disabled:opacity-50"
            disabled={disabled}
            aria-label={addAs ? action + " · " + label : undefined}
            title={action + " · " + label}
            onClick={() => choose(take)}
          >
            <Icon
              size={16}
              className="shrink-0 text-ink-300 group-hover:text-ember-300"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">
                {take.clip.name}
              </span>
              <span className="block text-xs text-ink-300">{label}</span>
            </span>
            {addAs && <Plus size={15} className="shrink-0 text-ember-300" />}
            {replace?.cutId === take.cut.id && (
              <span className="text-xs text-ember-300">Current</span>
            )}
          </button>
        );
      })}
      {!!originals.length && (
        <div className="bg-ink-950">
          <p className="px-3 pt-2 text-xs text-ink-300">
            Prepare or enable in Media
          </p>
          {originals.map((clip) => (
            <button
              key={clip.id}
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-ink-800"
              onClick={() => media(clip.id)}
            >
              <FolderOpen size={15} className="shrink-0" />
              <span className="truncate" title={clip.name}>
                {clip.name}
              </span>
              <span className="ml-auto shrink-0 text-xs text-ember-300">
                Open in Media
              </span>
            </button>
          ))}
        </div>
      )}
      {!takes.length && !originals.length && (
        <div className="p-4 text-center text-xs text-ink-300">
          {query.trim()
            ? "No matches"
            : video
              ? "Prepare a video in Media to use it here."
              : "Prepare a recording in Media to use it here."}
        </div>
      )}
    </>
  );
}

export function AvailableTracks({
  library,
  playlist,
  groups,
  target,
  selectGroup,
  disabled,
  full,
  choose,
  media,
}: {
  library: Library;
  playlist: boolean;
  groups: AudioGroup[];
  target?: AudioGroup;
  selectGroup: (id: string) => void;
  disabled: boolean;
  full: boolean;
  choose: (track: SceneTrack) => void;
  media: (kind: AudioKind, initialClip?: string) => void;
}) {
  const [kindsByGroup, setKinds] = useState<Record<string, AudioKind>>({});
  const key = target?.id ?? "";
  const kind =
    kindsByGroup[key] ??
    (target?.mode === "cues"
      ? "dialogue"
      : target?.mode === "together"
        ? "ambience"
        : "music");
  const recordings = useRecordings(library, false);
  // Volume changes update the draft continuously. Keep the list stable
  // while making each click act on the latest draft.
  const actions = useRef({ choose, media });
  useLayoutEffect(() => {
    actions.current = { choose, media };
  }, [choose, media]);
  const rows = useMemo(
    () => (
      <RecordingList
        recordings={recordings}
        addAs={kind}
        disabled={full}
        media={(id) => actions.current.media(kind, id)}
        choose={(take) => actions.current.choose(newTrack(take, kind))}
      />
    ),
    [recordings, kind, full],
  );
  const hint =
    kind === "effect"
      ? "Soundboard"
      : playlist
        ? "End of playlist"
        : kind === "dialogue"
          ? "Play once"
          : "Loop on show";
  return (
    <section
      aria-label="Available tracks"
      className="flex min-h-0 min-w-0 flex-col"
    >
      <fieldset
        disabled={disabled}
        className="min-w-0 space-y-2 border-b border-ink-800 p-3 disabled:opacity-60"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h2 className="text-sm font-semibold">Available tracks</h2>
          <button
            type="button"
            className={choice + " text-ember-300"}
            onClick={() => media(kind, recordings.first)}
          >
            <FolderOpen size={14} /> Open Media
          </button>
        </div>
        <div className="relative">
          <Search
            size={14}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-400"
          />
          <input
            type="search"
            aria-label="Find a recording"
            placeholder="Find a recording"
            className={field + " pl-8!"}
            value={recordings.query}
            onChange={(e) => recordings.setQuery(e.target.value)}
          />
        </div>
        <div
          className={
            target
              ? "grid grid-cols-[minmax(6rem,2fr)_minmax(0,3fr)] gap-2"
              : "flex flex-wrap items-center gap-2"
          }
        >
          <label
            className={
              target
                ? "grid min-w-0 gap-1 text-ink-300"
                : "flex items-center gap-2 text-ink-300"
            }
          >
            <span className="shrink-0">Add as</span>
            <select
              className="min-w-0 rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-ink-100"
              value={kind}
              disabled={full}
              onChange={(e) =>
                setKinds({
                  ...kindsByGroup,
                  [key]: e.target.value as AudioKind,
                })
              }
            >
              {audioKinds.map((k) => (
                <option key={k} value={k}>
                  {kinds[k]}
                </option>
              ))}
            </select>
          </label>
          {target ? (
            <label className="grid min-w-0 gap-1 text-ink-300">
              Add to group
              <select
                className="min-w-0 truncate rounded-md border border-ink-700 bg-ink-950 px-2 py-1 text-ink-100"
                title={target.name}
                value={target.id}
                disabled={full}
                onChange={(e) => selectGroup(e.target.value)}
              >
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            !full && <span className="ml-auto text-ink-300">{hint}</span>
          )}
        </div>
        {full && (
          <p role="status" className="text-amber-200">
            Track limit reached. Remove a track or video to add another.
          </p>
        )}
      </fieldset>
      <fieldset
        disabled={disabled}
        className="max-h-60 min-h-0 min-w-0 overflow-auto disabled:opacity-60 @min-[56rem]:max-h-none"
      >
        {rows}
      </fieldset>
    </section>
  );
}

// Only video layers and replacements need a modal. New audio is picked inline.
export function TrackPicker({
  library,
  replace,
  choose,
  media,
  close,
}: {
  library: Library;
  replace?: SceneTrack;
  choose: (track: SceneTrack) => void;
  close: () => void;
  media: RenderMedia;
}) {
  const video = !replace || !!replace.video;
  const recordings = useRecordings(library, video);
  const [libraryView, setLibraryView] = useState<{ initialClip?: string }>();
  function chooseTake(take: Take) {
    choose(
      replace ? replaceTake(replace, take) : newTrack(take, "video", true),
    );
  }
  if (libraryView)
    return media({
      initialClip: libraryView.initialClip,
      close: () => setLibraryView(undefined),
      picker: {
        video,
        label: replace ? "Replace track" : "Add video",
        choose: chooseTake,
      },
    });
  const search = video ? "Find a video" : "Find a recording";
  return (
    <SceneDialog
      title={replace ? "Replace playback copy" : "Add video layer"}
      close={close}
    >
      <p className="text-xs text-ink-300">
        {video
          ? "Videos start muted behind maps, text and pictures. Screens receive each clip in full, even where layers overlap."
          : "Choose a recording or use the sound from a video."}
      </p>
      <div className="flex items-center gap-2">
        <input
          type="search"
          data-scene-focus
          placeholder={search}
          aria-label={search}
          className={field}
          value={recordings.query}
          onChange={(e) => recordings.setQuery(e.target.value)}
        />
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 border border-ink-700"
          onClick={() =>
            setLibraryView({
              initialClip: recordings.query.trim()
                ? recordings.first
                : replace?.clipId,
            })
          }
        >
          <FolderOpen size={14} /> Open Media
        </Button>
      </div>
      <div className="max-h-60 overflow-auto rounded-md border border-ink-700">
        <RecordingList
          recordings={recordings}
          replace={replace}
          choose={chooseTake}
          media={(initialClip) => setLibraryView({ initialClip })}
        />
      </div>
    </SceneDialog>
  );
}
