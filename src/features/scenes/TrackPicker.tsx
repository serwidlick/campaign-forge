import { Film, FolderOpen, Music2, Plus, Repeat, Search } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import { Button } from "@/components/Button";
import {
  availableTakes,
  canPrepareClip,
  clock,
  cutLabel,
  newTrack,
  replaceTake,
  type Take,
} from "./media-model";
import { ambienceGroup, newAudioTrack } from "./audio/groups";
import type { AudioTrackTarget } from "./audio/track-order";
import type { RenderMedia } from "./MediaLibrary";
import {
  clipById,
  maxTracks,
  searchByName,
  type AudioGroup,
  type Library,
  type SceneTrack,
} from "./model";
import { SceneDialog } from "./SceneDialog";
import { choice, field } from "./scene-style";

const takeKey = (take: Take) => take.clip.id + ":" + take.cut.id;

function useRecordings({ clips, builtInSounds }: Library, video: boolean) {
  const [query, setQuery] = useState("");
  return useMemo(() => {
    const matches = searchByName(clips ?? [], query);
    const takes = availableTakes({ clips: matches }, video);
    const hasSounds = !video && !!builtInSounds?.length;
    const sounds = hasSounds
      ? availableTakes({ clips: searchByName(builtInSounds, query) }, false)
      : [];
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
    return {
      takes,
      sounds,
      hasSounds,
      originals,
      first,
      video,
      query,
      setQuery,
    };
  }, [clips, builtInSounds, query, video]);
}

function RecordingList({
  recordings: { takes, sounds, hasSounds, originals, query, video },
  choose,
  media,
  replace,
  adding,
  soundHint,
  recordingHint,
  disabled,
}: {
  recordings: ReturnType<typeof useRecordings>;
  choose: (take: Take, builtIn: boolean) => void;
  media: (id: string) => void;
  replace?: SceneTrack;
  // In the mix sidebar a recording is added straight away, or dragged into place.
  adding?: boolean;
  soundHint?: string;
  recordingHint?: string;
  disabled?: boolean;
}) {
  function row(take: Take, builtIn: boolean) {
    const label = builtIn
      ? "Loop · " + clock(take.clip.durationMs)
      : (!video && take.cut.video ? "Video sound · " : "") +
        cutLabel(take.cut, take.clip.durationMs);
    const action = adding ? "Add " + take.clip.name : take.clip.name;
    const Icon = builtIn ? Repeat : take.cut.video ? Film : Music2;
    return (
      <button
        key={takeKey(take)}
        type="button"
        data-drag-source={adding ? takeKey(take) : undefined}
        className="group flex w-full min-w-0 items-center gap-2 border-b border-ink-800 px-3 py-2 text-left last:border-0 enabled:hover:bg-ink-800 disabled:opacity-50 data-drag-source:select-none"
        disabled={disabled}
        aria-label={adding ? action + " · " + label : undefined}
        title={
          action + " · " + label + (adding ? " · Click or drag to add" : "")
        }
        onClick={() => choose(take, builtIn)}
      >
        <Icon
          size={16}
          className="shrink-0 text-ink-300 group-hover:text-ember-300"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{take.clip.name}</span>
          {!builtIn && (
            <span className="block text-xs text-ink-300">{label}</span>
          )}
        </span>
        {builtIn && (
          <span className="text-xs tabular-nums text-ink-300">
            {clock(take.clip.durationMs)}
          </span>
        )}
        {adding && <Plus size={15} className="shrink-0 text-ember-300" />}
        {replace?.cutId === take.cut.id && (
          <span className="text-xs text-ember-300">Current</span>
        )}
      </button>
    );
  }
  return (
    <>
      {!!sounds.length && (
        <section
          aria-label="Built-in sounds"
          className="border-b border-ink-700"
        >
          <h3 className="px-3 pt-2 font-semibold text-ink-100">
            Built-in sounds
          </h3>
          {soundHint && (
            <p className="truncate px-3 text-xs text-ink-300" title={soundHint}>
              {soundHint}
            </p>
          )}
          {sounds.map((take) => row(take, true))}
        </section>
      )}
      {hasSounds && !!takes.length && (
        <div className="px-3 pt-2">
          <h3 className="font-semibold text-ink-100">Campaign recordings</h3>
          {recordingHint && (
            <p className="truncate text-xs text-ink-300" title={recordingHint}>
              {recordingHint}
            </p>
          )}
        </div>
      )}
      {takes.map((take) => row(take, false))}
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
      {!sounds.length && !takes.length && !originals.length && (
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
  disabled,
  full,
  choose,
  dropRef,
  media,
}: {
  library: Library;
  playlist: boolean;
  groups: AudioGroup[];
  // Clicked campaign recordings go into the bottom group.
  target?: AudioGroup;
  disabled: boolean;
  full: boolean;
  choose: (track: SceneTrack, place?: AudioTrackTarget) => void;
  // Filled in here so the mix can hand over a recording dropped onto it.
  dropRef: RefObject<
    ((key: string, place: AudioTrackTarget) => void) | undefined
  >;
  media: (initialClip?: string) => void;
}) {
  const recordings = useRecordings(library, false);
  const ambience = ambienceGroup(groups);
  const soundHint = ambience
    ? "Loops in " + ambience.name
    : groups.length >= maxTracks
      ? "Drag into an existing group"
      : groups.length
        ? "Creates a looping Ambience group"
        : "Loops on Show";
  const hint = target
    ? "Adds to " + target.name
    : playlist
      ? "Adds to the end of the playlist"
      : "Adds a track that loops on Show";
  // Volume changes update the draft continuously. Keep the list stable
  // while making each click act on the latest draft.
  const actions = useRef({ choose, media, target });
  useLayoutEffect(() => {
    actions.current = { choose, media, target };
    dropRef.current = (dropped, place) => {
      const take = [...recordings.sounds, ...recordings.takes].find(
        (t) => takeKey(t) === dropped,
      );
      const group = groups.find((g) => g.id === place.groupId);
      if (take) choose(newAudioTrack(take, group), place);
    };
  });
  const rows = useMemo(
    () => (
      <RecordingList
        recordings={recordings}
        adding
        soundHint={full ? undefined : soundHint}
        recordingHint={full ? undefined : hint}
        disabled={full}
        media={(id) => actions.current.media(id)}
        choose={(take, builtIn) => {
          const { choose, target } = actions.current;
          if (builtIn) choose(newTrack(take, "ambience"));
          else choose(newAudioTrack(take, target), { groupId: target?.id });
        }}
      />
    ),
    [recordings, full, soundHint, hint],
  );
  return (
    <section
      aria-label="Available tracks"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <fieldset
        disabled={disabled}
        className="min-w-0 space-y-2 border-b border-ink-800 p-3 disabled:opacity-60"
      >
        <h2 className="sr-only">Available tracks</h2>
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
        {full ? (
          <p role="status" className="text-amber-200">
            Track limit reached. Remove a track or video to add another.
          </p>
        ) : (
          !recordings.hasSounds && (
            <p className="truncate text-ink-300" title={hint}>
              {hint}
            </p>
          )
        )}
      </fieldset>
      <fieldset
        disabled={disabled}
        className="max-h-60 min-h-0 min-w-0 overflow-auto disabled:opacity-60 @min-[56rem]:max-h-none @min-[56rem]:flex-1"
      >
        {rows}
      </fieldset>
      <fieldset
        disabled={disabled}
        className="shrink-0 border-t border-ink-800 p-1.5 disabled:opacity-60"
      >
        <button
          type="button"
          className={choice + " w-full justify-start text-ember-300"}
          title="Import or prepare recordings in Media"
          onClick={() => media(recordings.first)}
        >
          <FolderOpen size={14} /> Open Media
        </button>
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
                : clipById(library.clips, replace?.clipId)?.id,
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
