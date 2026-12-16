import { AudioLines, ListMusic, Music2 } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/Button";
import { AudioChannel } from "./AudioChannel";
import { useTrackReorder } from "./audio/use-track-reorder";
import { AudioGroupSection, AudioGroupTools } from "./AudioGroups";
import { AudioPlayback } from "./AudioPlayback";
import type { AudioTrackTarget } from "./audio/track-order";
import { hasManualLoops, lastAudioGroup } from "./audio/groups";
import { playlistTracks, withoutTrack } from "./media-model";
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
import { SceneAlert } from "./SceneAlert";
import { choice } from "./scene-style";
import { MixerRange, Seconds } from "./track-controls";
import { TrackInspector, type TrackProps } from "./TrackInspector";
import { AvailableTracks } from "./TrackPicker";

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
    // The draft itself. `editor` shows it grouped and saves the grouping
    // with the first audio edit.
    draft: TrackProps["editor"];
    inspector: RefObject<HTMLElement | null>;
    // The sidebar shows one tool at a time: the recordings to add, or the
    // selected track's settings.
    settings: boolean;
    showSettings: (on: boolean) => void;
    open: (s: Scene) => void;
    // A place puts the new track at that point in the mix, not at the end.
    add: (track: SceneTrack, place?: AudioTrackTarget) => void;
    media: (initialClip?: string) => void;
    editVideo: (id: string) => void;
  },
) {
  const { editor, draft, add, replace, open, media, editVideo, inspector } =
    props;
  const { showSettings } = props;
  const sidebar = useRef<HTMLElement>(null);
  const recordings = useRef<HTMLDivElement>(null);
  // The list owns the recordings and how each is added, so it handles drops.
  const dropRecording =
    useRef<(key: string, place: AudioTrackTarget) => void>(undefined);
  const tabs = useId();
  const { scene, library, track, offline, patch, endBurst } = editor;
  const preview = useAudition(scene, library, offline);
  const tracks = scene.tracks ?? [];
  const groups = scene.audioGroups ?? [];
  const grouped = groups.length > 0;
  // Grouping turns manual loops into one-shot cues once it is saved.
  const loopsBecomeCues = scene !== draft.scene && hasManualLoops(draft.scene);
  const [created, setCreated] = useState<string>();
  const target = lastAudioGroup(scene);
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
  const reorder = useTrackReorder(sortable, editor, recordings, (key, place) =>
    dropRecording.current?.(key, place),
  );
  const mode =
    !grouped && library.audioPlaylist
      ? (scene.audioMode ?? "together")
      : "together";
  const eligible = playlistTracks(scene);
  const playlist = mode === "together" ? undefined : eligible;
  const tool = track && props.settings ? "settings" : "add";
  // Show one sidebar tool and bring it into view. The panel may be hidden
  // until this renders, so render before scrolling.
  function reveal(settings: boolean) {
    flushSync(() => showSettings(settings));
    const node = settings ? inspector : sidebar;
    if (settings) node.current?.scrollTo({ top: 0 });
    node.current?.scrollIntoView({ block: "nearest" });
  }
  function switchTool(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const other = event.currentTarget.parentElement?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="false"]:enabled',
    );
    if (!other) return;
    event.preventDefault();
    other.focus();
    other.click();
  }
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
        className="space-y-1"
        ref={selected ? rows : undefined}
      >
        {group && !items.length && (
          <p className="rounded-md border border-dashed border-ink-700 py-2 text-center text-xs text-ink-300">
            Drag a recording or a track here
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
              editor.selectTrack(t.id);
              reveal(true);
            }}
            remove={() => {
              // The settings tab has nothing to show for a removed track.
              if (t === track) showSettings(false);
              patch(withoutTrack(scene, t.id));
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
        ?.querySelector(`[data-sort-group="${CSS.escape(added.current)}"]`)
        ?.scrollIntoView({ block: "nearest" });
      added.current = undefined;
    }
  }, [target?.id, mixer]);
  const groupTools = library.audioGroups && (
    <fieldset
      disabled={offline || editor.loading || editor.pending}
      className="min-w-0 disabled:opacity-60"
    >
      <AudioGroupTools
        editor={editor}
        activate={(id, fresh) => {
          if (fresh) setCreated(id);
          added.current = id;
          showSettings(false);
        }}
      />
    </fieldset>
  );
  return (
    <div className="relative grid min-h-0 min-w-0 flex-1 auto-rows-max grid-cols-[minmax(0,1fr)] content-start overflow-auto text-xs @min-[56rem]:grid-rows-[auto_minmax(0,1fr)] @min-[56rem]:overflow-hidden">
      {/* On narrow screens the library follows the mix. Anchor the scroll
          position to the library while new channels appear above it. */}
      <div
        data-sort-sticky
        className="@container/mixer sticky top-0 z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-ink-800 bg-ink-950 p-3 @max-[56rem]:[overflow-anchor:none] @min-[70rem]:px-5"
      >
        <h2
          className={
            tracks.length
              ? "sr-only"
              : "mr-auto flex items-center gap-2 text-sm font-semibold"
          }
        >
          <AudioLines size={17} className="text-ember-300" />
          Scene audio
        </h2>
        {/* A manual cue can be auditioned even when the full mix is silent.
            Its Stop action must not push the volume slider or tracks away. */}
        {tracks.length > 0 && <AuditionButton preview={preview} />}
        {preview.error && (
          <div className="absolute top-full left-3 right-3 mt-1 w-fit max-w-[calc(100%-1.5rem)]">
            <SceneAlert
              inline
              message={preview.error}
              dismiss={() => preview.stop()}
            />
          </div>
        )}
        {tracks.length > 0 && (
          <fieldset
            disabled={offline}
            className="flex min-w-0 flex-[1_1_11rem] flex-wrap items-center gap-x-4 gap-y-2 disabled:opacity-60"
          >
            {audioTracks(scene, false).length > 0 && (
              <div className="min-w-40 max-w-80 flex-1">
                <MixerRange
                  label="Scene volume"
                  value={scene.master ?? 1}
                  change={(master) => patch({ master }, "master")}
                  finish={endBurst}
                />
              </div>
            )}
            <Seconds
              inline
              label="Crossfade"
              ms={scene.crossfadeMs ?? 0}
              change={(crossfadeMs) => patch({ crossfadeMs }, "crossfade")}
              finish={endBurst}
            />
          </fieldset>
        )}
        {tracks.length > maxTracks - 4 && (
          <span className="text-ink-300 tabular-nums">
            {tracks.length}/{maxTracks} tracks
          </span>
        )}
        {tracks.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto border border-ink-700 @min-[56rem]/scenes:hidden"
            title="Tracks"
            onClick={() => reveal(false)}
          >
            <ListMusic size={14} />{" "}
            <span className="@max-[22rem]/mixer:sr-only">Tracks</span>
          </Button>
        )}
      </div>
      <div
        ref={mixer}
        className="@container/mixer relative flex min-w-0 flex-col gap-3 p-3 @max-[56rem]:[overflow-anchor:none] @min-[56rem]:overflow-auto @min-[70rem]:px-5"
      >
        {reorder.feedback}
        {loopsBecomeCues && (
          <p className="text-amber-200">
            Manual loops will play once as cues after you change this mix. Move
            them to a Together group to keep them looping.
          </p>
        )}
        {/* Without groups, a recording dropped anywhere here joins the mix. */}
        <div
          data-drop-zone
          data-receiving={
            (reorder.adding &&
              reorder.target &&
              !reorder.target.groupId &&
              !reorder.target.anchorId) ||
            undefined
          }
          className="flex min-w-0 flex-1 flex-col rounded-md data-receiving:bg-ember-500/10 data-receiving:outline data-receiving:outline-ember-400"
        >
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
              <div ref={sortable} className="space-y-3 empty:hidden">
                {!grouped
                  ? audio.length > 0 && channelRows(audio)
                  : groups.map((group) => {
                      const members = audio.filter(
                        (t) => t.groupId === group.id,
                      );
                      return (
                        <AudioGroupSection
                          key={group.id}
                          group={group}
                          editor={editor}
                          fresh={created === group.id}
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
              {grouped && groupTools}
              {soundtracks.length > 0 && (
                <>
                  <h3 className="border-t border-ink-800 pt-3 font-semibold">
                    Video soundtracks
                  </h3>
                  {channelRows(soundtracks)}
                </>
              )}
            </fieldset>
          ) : (
            <div
              ref={sortable}
              className="mx-auto flex max-w-sm flex-1 flex-col items-center justify-center gap-2 py-3 text-center @min-[56rem]:py-8"
            >
              <Music2 size={26} className="text-ink-400" />
              <h3 className="font-semibold text-sm">No tracks in this scene</h3>
              <p className="text-ink-300">
                Click a recording in Add tracks, or drag it here. Video
                soundtracks appear here automatically.
              </p>
            </div>
          )}
        </div>
        {/* Live mixes are compared with, and applied to, the saved layout. */}
        <SaveMix editor={draft} open={open} />
      </div>
      <aside
        ref={sidebar}
        aria-label="Audio tools"
        className="flex min-h-0 min-w-0 scroll-mt-32 flex-col border-t border-ink-800 bg-ink-900 @min-[56rem]:col-start-2 @min-[56rem]:row-span-2 @min-[56rem]:row-start-1 @min-[56rem]:w-70 @min-[56rem]:overflow-hidden @min-[56rem]:border-t-0 @min-[56rem]:border-l @min-[70rem]:w-76"
      >
        <div
          role="tablist"
          aria-label="Track tools"
          className="flex shrink-0 gap-1 border-b border-ink-800 p-1.5"
        >
          {(
            [
              ["add", "Add tracks"],
              ["settings", "Track settings"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={tabs + id}
              aria-selected={tool === id}
              aria-controls={tabs + id + "panel"}
              tabIndex={tool === id ? 0 : -1}
              disabled={id === "settings" && !track}
              title={
                id === "settings" && !track
                  ? "Select a track in the mix to change its settings"
                  : undefined
              }
              className={
                choice +
                " flex-1 justify-center aria-selected:bg-ember-500/15 aria-selected:text-ember-300"
              }
              onKeyDown={switchTool}
              onClick={() => showSettings(id === "settings")}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          ref={recordings}
          role="tabpanel"
          id={tabs + "addpanel"}
          aria-labelledby={tabs + "add"}
          hidden={tool !== "add"}
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <AvailableTracks
            key={scene.id}
            library={library}
            playlist={!!playlist}
            groups={groups}
            target={target}
            disabled={offline || editor.loading || editor.pending}
            full={tracks.length >= maxTracks}
            dropRef={dropRecording}
            choose={(t, place) => {
              showSettings(false);
              add(t, place);
            }}
            media={media}
          />
        </div>
        <div
          role="tabpanel"
          id={tabs + "settingspanel"}
          aria-labelledby={tabs + "settings"}
          hidden={tool !== "settings"}
          className="min-h-0 min-w-0 flex-1"
        >
          {track && (
            <section
              ref={inspector}
              aria-label="Track inspector"
              className="min-h-0 min-w-0 scroll-mt-32 @min-[56rem]:h-full @min-[56rem]:scroll-mt-0 @min-[56rem]:overflow-auto @min-[56rem]:[scrollbar-gutter:stable]"
            >
              {poster && !offline && (
                <div className="p-3">
                  <VideoShortcut
                    editor={editor}
                    editVideo={() => editVideo(poster.id)}
                  />
                </div>
              )}
              <TrackInspector
                key={track.id}
                track={track}
                editor={editor}
                playlist={playlist}
                replace={replace}
                editVideo={() => editVideo(track.id)}
              />
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
