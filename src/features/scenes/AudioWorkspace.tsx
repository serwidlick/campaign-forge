import { AudioLines, ListMusic, Music2 } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Button } from "@/components/Button";
import { AudioChannel } from "./AudioChannel";
import { useTrackReorder } from "./audio/use-track-reorder";
import { AudioGroupSection, AudioGroupTools } from "./AudioGroups";
import { AudioPlayback } from "./AudioPlayback";
import { InspectorSection } from "./InspectorSection";
import { playlistTracks } from "./media-model";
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
import { title } from "./scene-style";
import { MixerRange, Seconds } from "./track-controls";
import { TrackInspector, type TrackProps } from "./TrackInspector";
import { AvailableTracks, type AudioKind } from "./TrackPicker";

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
  // Keep fixed video rows outside the drop zone, even in an ungrouped mix.
  const audio = tracks.filter((t) => !t.video);
  const soundtracks = tracks.filter((t) => t.video);
  const sortable = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const selectedRows = track?.video
    ? soundtracks
    : audio.filter((t) => t.groupId === track?.groupId);
  const mixer = useRevealRow(
    track ? selectedRows.indexOf(track) : -1,
    track && (track.groupId ?? "") + track.id,
    rows,
  );
  const reorder = useTrackReorder(sortable, editor, setDestination);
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
    const selected = track && items.includes(track);
    return (
      <div
        data-sort-rows
        className="space-y-2"
        ref={selected ? rows : undefined}
      >
        {group && !items.length && (
          <p className="rounded-md border border-dashed border-ink-700 py-2 text-center text-xs text-ink-300">
            Drop a track here
          </p>
        )}
        {items.map((t) => (
          <AudioChannel
            key={t.id}
            track={t}
            editor={editor}
            preview={preview}
            group={group}
            order={group ? items : playlist}
            reorder={reorder}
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
      <div
        data-sort-sticky
        className="@container/mixer sticky top-0 z-10 space-y-3 border-b border-ink-800 bg-ink-950 p-3 @max-[56rem]:[overflow-anchor:none] @min-[70rem]:px-5"
      >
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
        {reorder.feedback}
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
            {(grouped || audio.length > 0) && (
              <div ref={sortable} className="space-y-3">
                {!grouped
                  ? channelRows(audio)
                  : groups.map((group) => {
                      const members = audio.filter(
                        (t) => t.groupId === group.id,
                      );
                      return (
                        <AudioGroupSection
                          key={group.id}
                          group={group}
                          editor={editor}
                          active={target?.id === group.id}
                          choose={() => {
                            setDestination(group.id);
                            sidebar.current?.scrollIntoView({
                              block: "nearest",
                            });
                          }}
                          count={members.length}
                          receiving={
                            reorder.target?.groupId === group.id &&
                            !reorder.target.anchorId
                          }
                        >
                          {channelRows(members, group)}
                        </AudioGroupSection>
                      );
                    })}
              </div>
            )}
            {soundtracks.length > 0 && (
              <>
                <h3 className="border-t border-ink-800 pt-3 font-semibold">
                  Video soundtracks
                </h3>
                {channelRows(soundtracks)}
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
