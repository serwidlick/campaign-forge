import {
  AudioLines,
  Bell,
  Film,
  Headphones,
  ListMusic,
  Lock,
  Mic,
  Music2,
  Repeat2,
  Square,
  Volume2,
  VolumeX,
  Waves,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Button } from "@/components/Button";
import { trackStart } from "./audio/audition-plan";
import { AudioGroupSection, AudioGroupTools } from "./AudioGroups";
import { AudioPlayback, PlaylistPosition } from "./AudioPlayback";
import { InspectorSection } from "./InspectorSection";
import { channelLabel } from "./channel-label";
import {
  clock,
  kinds,
  playlistTracks,
  trackCut,
  withTrack,
} from "./media-model";
import { AuditionButton, MediaPreview } from "./MediaPreview";
import { useAudition } from "./use-audition";
import { useRevealRow } from "./use-reveal-row";
import {
  maxTracks,
  visibleVideos,
  type AudioGroup,
  type Scene,
  type SceneTrack,
} from "./model";
import { audioTracks } from "./playback-routing";
import { SaveMix } from "./SaveMix";
import { icon, title } from "./scene-style";
import { MixerRange, Seconds } from "./track-controls";
import { TrackInspector, type TrackProps } from "./TrackInspector";
import { AvailableTracks, type AudioKind } from "./TrackPicker";

const channels = {
  music: [Music2, "bg-ember-500/15 text-ember-300"],
  ambience: [Waves, "bg-teal-400/15 text-teal-300"],
  video: [Film, "bg-sky-400/15 text-sky-300"],
  dialogue: [Mic, "bg-violet-400/15 text-violet-300"],
  effect: [Bell, "bg-amber-400/15 text-amber-300"],
} as const;

function Channel({
  editor,
  track,
  inspect,
  preview,
  order,
  group,
}: {
  preview: ReturnType<typeof useAudition>;
  editor: TrackProps["editor"];
  track: SceneTrack;
  inspect: () => void;
  order?: SceneTrack[];
  group?: AudioGroup;
}) {
  const { scene, library, patch, endBurst } = editor;
  const selected = track === editor.track;
  const cut = trackCut(track, library);
  const position = (order?.indexOf(track) ?? -1) + 1;
  const queued = position > 0 && (!group || group.mode === "playlist");
  const [Glyph, colour] = channels[track.kind];
  const status = track.video?.hidden
    ? "Hidden"
    : track.video && !track.video.audio
      ? "Silent"
      : null;
  const name = channelLabel(scene, track);
  const muteLabel = (track.muted ? "Unmute " : "Mute ") + name;
  const playing = preview.playing?.trackId === track.id;
  const auditionLabel =
    (playing ? "Stop audition · " : "Audition track · ") +
    name +
    " · this device";
  const trigger =
    !group && track.kind === "effect"
      ? "Soundboard"
      : {
          show: "On show",
          turn: "Public turn change",
          manual: group ? "Manual cue" : "Manual",
        }[trackStart(scene, track)];
  return (
    <div
      className={
        "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border p-2 @min-[30rem]/mixer:gap-x-3 @min-[30rem]/mixer:px-3 " +
        (selected
          ? "border-ember-400/70 bg-ember-500/10"
          : "border-ink-800 bg-ink-900 hover:border-ink-600")
      }
    >
      {order && position > 0 && (queued || order.length > 1) && (
        <PlaylistPosition
          editor={editor}
          track={track}
          position={position}
          total={order.length}
          numbered={queued}
        />
      )}
      {!status && (
        <button
          type="button"
          aria-label={auditionLabel}
          aria-pressed={playing}
          title={
            track.muted
              ? "Unmute to audition this track"
              : !cut
                ? "Check the playback copy in Media"
                : auditionLabel
          }
          disabled={!preview.available || !cut || track.muted}
          onClick={() => (playing ? preview.stop() : preview.start(track))}
          className={
            icon +
            " size-8 border border-ink-700 aria-pressed:border-ember-400/60"
          }
        >
          {playing ? <Square size={14} /> : <Headphones size={15} />}
        </button>
      )}
      <button
        type="button"
        aria-pressed={selected}
        aria-label={name}
        onClick={inspect}
        className="flex min-w-0 flex-1 items-center gap-2 rounded text-left"
      >
        {!position && (
          <span
            className={
              "hidden size-8 shrink-0 items-center justify-center rounded-md @min-[32rem]/mixer:flex " +
              colour
            }
          >
            <Glyph size={17} />
          </span>
        )}
        <span className="min-w-0 space-y-0.5">
          <span className="block truncate text-sm font-medium" title={name}>
            {name}
          </span>
          <span className="flex flex-wrap items-center gap-x-1 text-[11px] text-ink-300">
            {track.video?.locked && <Lock size={11} aria-label="Locked" />}
            {track.video ? "Video sound" : kinds[track.kind]}
            {cut ? (
              <span className="tabular-nums">
                · {clock(cut.endMs - cut.startMs)}
              </span>
            ) : (
              <span className="text-amber-200">· Check copy</span>
            )}
            {queued && track.muted && (
              <span className="text-amber-200">· Muted, time reserved</span>
            )}
            {!status && !queued && (
              <>
                <span>· {trigger}</span>
                {track.loop && group?.mode !== "cues" && (
                  <Repeat2 size={13} aria-label="Loop" />
                )}
              </>
            )}
          </span>
        </span>
      </button>
      {status ? (
        <span className="text-ink-300">{status}</span>
      ) : (
        <fieldset
          disabled={track.video?.locked}
          className="flex w-full min-w-0 items-center gap-1 disabled:opacity-60 @min-[24rem]/mixer:w-[44%] @min-[24rem]/mixer:max-w-72"
        >
          <div className="min-w-0 flex-1">
            <MixerRange
              label={"Level · " + name}
              hideLabel
              value={track.level}
              change={(level) =>
                patch(withTrack(scene, { ...track, level }), track.id + "level")
              }
              finish={endBurst}
            />
          </div>
          <button
            type="button"
            aria-label={muteLabel}
            aria-pressed={track.muted}
            title={muteLabel}
            className={icon + " size-8"}
            onClick={() =>
              patch(withTrack(scene, { ...track, muted: !track.muted }))
            }
          >
            {track.muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
        </fieldset>
      )}
    </div>
  );
}

function VideoShortcut({
  editor: { scene, library },
  editVideo,
}: Pick<TrackProps, "editor"> & { editVideo: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  // The compact layout hides this shortcut. Avoid opening a video decoder
  // and seeking to the poster frame while its container has no width.
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setVisible(!!entry?.contentRect.width),
    );
    observer.observe(button.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <button
      ref={button}
      type="button"
      onClick={editVideo}
      aria-label="Edit video background"
      title="Edit video background"
      className="relative mx-auto hidden max-w-full overflow-hidden rounded-md bg-ink-950 @min-[56rem]:block"
      style={{
        aspectRatio: scene.canvas.join(" / "),
        width: scene.canvas[0] < scene.canvas[1] ? "5rem" : "100%",
      }}
    >
      {visible && <MediaPreview scene={scene} library={library} />}
    </button>
  );
}

export function AudioWorkspace(
  props: TrackProps & {
    inspector: RefObject<HTMLElement | null>;
    open: (s: Scene) => void;
    add: (track: SceneTrack, groupId?: string) => void;
    media: (kind: AudioKind, initialClip?: string, groupId?: string) => void;
    editVideo: (id: string) => void;
  },
) {
  const { editor, add, replace, open, media, editVideo, inspector } = props;
  const sidebar = useRef<HTMLElement>(null);
  const { scene, library, track, offline, patch, endBurst } = editor;
  const preview = useAudition(scene, library, offline);
  const tracks = scene.tracks ?? [];
  const groups = scene.audioGroups ?? [];
  const grouped = groups.length > 0;
  const [destination, setDestination] = useState<string>();
  const target =
    groups.find((g) => g.id === destination) ??
    groups.find((g) => g.id === track?.groupId) ??
    groups[0];
  const rows = useRef<HTMLDivElement>(null);
  const selectedRows = grouped
    ? tracks.filter((t) => t.groupId === track?.groupId)
    : tracks;
  const mixer = useRevealRow(
    track ? selectedRows.indexOf(track) : -1,
    track && (track.groupId ?? "") + track.id,
    rows,
  );
  const mode =
    !grouped && library.audioPlaylist
      ? (scene.audioMode ?? "together")
      : "together";
  const eligible = playlistTracks(scene);
  const playlist = mode === "together" ? undefined : eligible;
  const videos = visibleVideos(scene);
  const poster = videos.find((t) => t.id === track?.id) ?? videos.at(-1);
  useLayoutEffect(() => {
    inspector.current?.scrollTo({ top: 0 });
  }, [inspector, track?.id]);
  function channelRows(items: SceneTrack[], group?: AudioGroup) {
    const selected = !grouped || track?.groupId === group?.id;
    return (
      <div className="space-y-2" ref={selected ? rows : undefined}>
        {items.map((t) => (
          <Channel
            key={t.id}
            track={t}
            editor={editor}
            preview={preview}
            group={group}
            order={group ? items : playlist}
            inspect={() => {
              if (group) setDestination(group.id);
              editor.selectTrack(t.id);
              inspector.current?.scrollTo({ top: 0 });
              inspector.current?.scrollIntoView({ block: "nearest" });
            }}
          />
        ))}
      </div>
    );
  }
  const added = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (added.current && added.current === target?.id) {
      mixer.current
        ?.querySelector("[data-group-target]")
        ?.scrollIntoView({ block: "nearest" });
      added.current = undefined;
    }
  }, [target?.id, mixer]);
  return (
    <div className="relative grid min-h-0 min-w-0 flex-1 auto-rows-max grid-cols-[minmax(0,1fr)] content-start overflow-auto text-xs @min-[56rem]:grid-rows-[auto_minmax(0,1fr)] @min-[56rem]:overflow-hidden">
      {/* On narrow screens the library follows the mix. Anchor the scroll
          position to the library while new channels appear above it. */}
      <div className="@container/mixer sticky top-0 z-10 space-y-3 border-b border-ink-800 bg-ink-950 p-3 @max-[56rem]:[overflow-anchor:none] @min-[70rem]:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            className={
              "mr-auto flex items-center gap-2 text-sm font-semibold" +
              (tracks.length ? " @max-[27rem]/mixer:sr-only" : "")
            }
          >
            <AudioLines size={17} className="text-ember-300" />
            Scene setup
            <span className="hidden text-xs font-normal text-ink-300 @min-[34rem]/mixer:inline">
              {tracks.length}/{maxTracks} tracks
            </span>
          </h2>
          {!offline && <AuditionButton preview={preview} />}
          {tracks.length > 0 && (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto border border-ink-700 @min-[56rem]/scenes:hidden"
              onClick={() =>
                sidebar.current?.scrollIntoView({ block: "start" })
              }
            >
              <ListMusic size={14} /> Tracks
            </Button>
          )}
        </div>
        {audioTracks(scene, false).length > 0 && (
          <fieldset
            disabled={offline}
            className="flex min-w-0 flex-col gap-1 disabled:opacity-60 @min-[32rem]/mixer:flex-row @min-[32rem]/mixer:items-center @min-[32rem]/mixer:gap-4"
          >
            <span className="shrink-0 text-ink-300">
              Use Now playing for live levels.
            </span>
            <div className="min-w-0 @min-[32rem]/mixer:ml-auto @min-[32rem]/mixer:max-w-80 @min-[32rem]/mixer:flex-1">
              <MixerRange
                label="Scene volume"
                value={scene.master ?? 1}
                change={(master) => patch({ master }, "master")}
                finish={endBurst}
              />
            </div>
          </fieldset>
        )}
      </div>
      <div
        ref={mixer}
        className="@container/mixer relative flex min-w-0 flex-col gap-3 p-3 @max-[56rem]:[overflow-anchor:none] @min-[56rem]:overflow-auto @min-[70rem]:px-5"
      >
        {library.audioGroups && (
          <fieldset
            disabled={offline || editor.loading || editor.pending}
            className="min-w-0 disabled:opacity-60"
          >
            <AudioGroupTools
              editor={editor}
              activate={(id) => {
                added.current = id;
                setDestination(id);
              }}
            />
          </fieldset>
        )}
        {tracks.length > 0 || grouped ? (
          <fieldset
            disabled={offline}
            className="min-w-0 space-y-3 disabled:opacity-60"
          >
            {!grouped &&
              library.audioPlaylist &&
              (eligible.length > 0 || playlist) && (
                <AudioPlayback
                  mode={mode}
                  count={eligible.length}
                  patch={patch}
                />
              )}
            {!grouped ? (
              channelRows(tracks)
            ) : (
              <>
                {groups.map((group) => {
                  const members = tracks.filter((t) => t.groupId === group.id);
                  return (
                    <AudioGroupSection
                      key={group.id}
                      group={group}
                      editor={editor}
                      active={target?.id === group.id}
                      choose={() => {
                        setDestination(group.id);
                        sidebar.current?.scrollIntoView({ block: "nearest" });
                      }}
                      count={members.length}
                    >
                      {channelRows(members, group)}
                    </AudioGroupSection>
                  );
                })}
                {tracks.some((t) => t.video) && (
                  <>
                    <h3 className="border-t border-ink-800 pt-3 font-semibold">
                      Video soundtracks
                    </h3>
                    {channelRows(tracks.filter((t) => t.video))}
                  </>
                )}
              </>
            )}
            {tracks.length > 0 && (
              <InspectorSection
                label="Crossfade"
                value={
                  scene.crossfadeMs
                    ? scene.crossfadeMs / 1000 + "s fade"
                    : "Cut"
                }
              >
                <Seconds
                  label="Crossfade"
                  ms={scene.crossfadeMs ?? 0}
                  change={(crossfadeMs) => patch({ crossfadeMs }, "crossfade")}
                  finish={endBurst}
                />
              </InspectorSection>
            )}
          </fieldset>
        ) : (
          <div className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-2 py-3 text-center @min-[56rem]:py-8">
            <Music2 size={26} className="text-ink-400" />
            <h3 className="font-semibold text-sm">No tracks in this scene</h3>
            <p className="text-ink-300">
              Choose a recording from Available tracks. Video soundtracks appear
              here automatically.
            </p>
          </div>
        )}
        <SaveMix editor={editor} open={open} />
      </div>
      <aside
        ref={sidebar}
        aria-label="Audio tools"
        className={
          "grid min-h-0 min-w-0 scroll-mt-32 grid-cols-[minmax(0,1fr)] border-t border-ink-800 bg-ink-900 @min-[56rem]:col-start-2 @min-[56rem]:row-span-2 @min-[56rem]:row-start-1 @min-[56rem]:w-70 @min-[56rem]:overflow-auto @min-[56rem]:border-t-0 @min-[56rem]:border-l @min-[70rem]:w-76 " +
          (track
            ? "@min-[56rem]:grid-rows-[minmax(14rem,42%)_minmax(10rem,1fr)]"
            : "@min-[56rem]:grid-rows-[minmax(14rem,1fr)]")
        }
      >
        <AvailableTracks
          key={scene.id}
          library={library}
          playlist={!!playlist}
          groups={groups}
          target={target}
          selectGroup={setDestination}
          disabled={offline || editor.loading || editor.pending}
          full={tracks.length >= maxTracks}
          choose={(t) => add(t, target?.id)}
          media={(kind, clip) => media(kind, clip, target?.id)}
        />
        {track && (
          <section
            ref={inspector}
            aria-label="Track inspector"
            className="min-h-0 min-w-0 scroll-mt-32 border-t border-ink-700 @min-[56rem]:scroll-mt-0 @min-[56rem]:overflow-auto @min-[56rem]:[scrollbar-gutter:stable]"
          >
            <div className="space-y-3 p-3">
              {poster && !offline && (
                <VideoShortcut
                  editor={editor}
                  editVideo={() => editVideo(poster.id)}
                />
              )}
              <div className={title}>Track settings</div>
            </div>
            <TrackInspector
              key={track.id}
              track={track}
              editor={editor}
              playlist={playlist}
              moveGroup={setDestination}
              replace={replace}
              editVideo={() => editVideo(track.id)}
            />
          </section>
        )}
      </aside>
    </div>
  );
}
