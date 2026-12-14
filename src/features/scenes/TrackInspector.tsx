import {
  Film,
  Music2,
  Plus,
  Replace,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useState, type RefObject } from "react";
import { Button } from "@/components/Button";

import { InspectorSection } from "./InspectorSection";
import { cutLabel, kinds, trackCut, withTrack } from "./media-model";
import { Audition } from "./MediaPreview";
import { maxTracks, type Scene, type SceneTrack } from "./model";
import { SaveMix } from "./SaveMix";
import { choice, field, icon } from "./scene-style";
import { MixerRange, Seconds } from "./track-controls";
import type { useScenes } from "./use-scenes";
import { VideoInspector } from "./VideoInspector";

export interface TrackProps {
  editor: ReturnType<typeof useScenes>;
  open: (scene: Scene) => void;
  player: RefObject<HTMLVideoElement | null>;
  select: (id?: string) => void;
  pick: (video: boolean, replace?: SceneTrack) => void;
  live: boolean;
}

function TrackSettings({
  track,
  editor,
  player,
  pick,
  select,
}: TrackProps & { track: SceneTrack }) {
  const { scene, patch, endBurst, library } = editor;
  const [editing, setEditing] = useState<string>();
  const cut = trackCut(track, library);
  const duration = cut ? cut.endMs - cut.startMs : 0;
  const video = track.video;
  const audible = !video || video.audio;
  function update(
    change: Partial<SceneTrack>,
    merge: boolean | string = false,
  ) {
    patch(
      withTrack(scene, { ...track, ...change }),
      typeof merge === "string" ? track.id + merge : merge,
    );
  }
  return (
    <div className="space-y-2 border-t border-ink-700 pt-2">
      <div className="flex items-center justify-between gap-1">
        <span className="truncate font-semibold">{kinds[track.kind]}</span>
        <button
          type="button"
          className={choice}
          disabled={video?.locked}
          onClick={() => pick(!!video, track)}
        >
          <Replace size={13} />
          {cut ? "Replace" : "Relink"}
        </button>
        <button
          type="button"
          className={icon + " text-red-300"}
          aria-label="Remove track"
          title="Remove track"
          disabled={video?.locked}
          onClick={() => {
            patch({ tracks: scene.tracks?.filter((t) => t.id !== track.id) });
            select();
          }}
        >
          <Trash2 size={14} />
        </button>
      </div>
      {cut ? (
        <p className="text-ink-300">{cutLabel(cut)}</p>
      ) : (
        <p className="text-amber-200">
          This copy is missing or unapproved. Relink or review it in Media.
        </p>
      )}
      <label className="block space-y-1">
        <span>
          {track.kind === "effect" ? "Soundboard name" : "Track name"}
        </span>
        <input
          type="text"
          className={field}
          maxLength={160}
          disabled={video?.locked}
          value={editing ?? track.name}
          onChange={(e) => {
            const name = e.target.value;
            setEditing(name);
            if (name.trim()) update({ name }, "name");
          }}
          onBlur={() => {
            setEditing(undefined);
            endBurst();
          }}
        />
      </label>
      {video && (
        <VideoInspector
          player={player}
          video={video}
          track={track}
          invalid={editor.setInvalid}
          finish={endBurst}
          cut={cut}
          update={(opts, merge) =>
            update({ video: { ...video, ...opts } }, merge)
          }
        />
      )}
      <fieldset
        disabled={video?.locked}
        className="min-w-0 space-y-2 disabled:opacity-60"
      >
        {track.kind === "effect" ? (
          <label className="block space-y-1">
            <span>When triggered again</span>
            <select
              className={field}
              value={track.overlap ? "overlap" : "restart"}
              onChange={(e) =>
                update({ overlap: e.target.value === "overlap" })
              }
            >
              <option value="restart">Restart</option>
              <option value="overlap">Overlap</option>
            </select>
          </label>
        ) : (
          <>
            <label className="flex items-center gap-2">
              <span>Start</span>
              <select
                aria-label="Track start"
                className={field}
                value={track.manual ? "manual" : "show"}
                onChange={(e) =>
                  update({ manual: e.target.value === "manual" })
                }
              >
                <option value="show">Start on Show</option>
                <option value="manual">Manual</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              <input
                className="accent-ember-400"
                type="checkbox"
                checked={track.loop}
                onChange={(e) => update({ loop: e.target.checked })}
              />
              Loop
            </label>
            {track.loop && !!duration && (
              <div className="grid grid-cols-2 gap-2">
                <Seconds
                  label="Loop from"
                  ms={track.loopStartMs ?? 0}
                  max={(track.loopEndMs ?? duration) - 1}
                  change={(loopStartMs) => update({ loopStartMs }, "loop-in")}
                  finish={endBurst}
                />
                <Seconds
                  label="Loop to"
                  ms={track.loopEndMs ?? duration}
                  min={(track.loopStartMs ?? 0) + 1}
                  max={duration}
                  change={(loopEndMs) => update({ loopEndMs }, "loop-out")}
                  finish={endBurst}
                />
              </div>
            )}
            {track.kind === "music" && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-ember-400"
                  checked={!!track.continueOnShow}
                  onChange={(e) => update({ continueOnShow: e.target.checked })}
                />
                Continue matching music
              </label>
            )}
          </>
        )}
        {audible && (
          <>
            <MixerRange
              label="Level"
              value={track.level}
              change={(level) => update({ level }, "level")}
              finish={endBurst}
            />
            <MixerRange
              label="Pan"
              pan
              value={track.pan}
              change={(pan) => update({ pan }, "pan")}
              finish={endBurst}
            />
          </>
        )}
        <InspectorSection
          label="Timing"
          value={track.delayMs ? track.delayMs / 1000 + "s delay" : "No delay"}
        >
          {audible && (
            <div className="grid grid-cols-2 gap-2">
              <Seconds
                label="Fade in"
                ms={track.fadeInMs}
                change={(fadeInMs) => update({ fadeInMs }, "fade-in")}
                finish={endBurst}
              />
              <Seconds
                label="Fade out"
                ms={track.fadeOutMs}
                change={(fadeOutMs) => update({ fadeOutMs }, "fade-out")}
                finish={endBurst}
              />
            </div>
          )}
          <Seconds
            label="Delay"
            ms={track.delayMs}
            max={3_600_000}
            change={(delayMs) => update({ delayMs }, "delay")}
            finish={endBurst}
          />
        </InspectorSection>
      </fieldset>
      {audible && !track.muted && (
        <Audition scene={scene} library={library} track={track} />
      )}
    </div>
  );
}

export function TrackInspector(props: TrackProps) {
  const { editor, select, pick, live } = props;
  const { scene, library, selected, endBurst, patch } = editor;
  const tracks = scene.tracks ?? [];
  const video = tracks.find((t) => t.video);
  const current = tracks.find((t) => t.id === selected);
  const missing = tracks.some((t) => !trackCut(t, library));
  return (
    <div className="mx-3 border-b border-ink-800 py-1 text-xs">
      <InspectorSection
        label="Audio & video"
        value={
          tracks.length
            ? tracks.length + (tracks.length === 1 ? " track" : " tracks")
            : "Add track"
        }
        notice={missing ? "Check copies" : undefined}
        initiallyOpen={!!current}
      >
        {live && (
          <p className="text-ink-300">
            Use Now playing for live sound. Stop live editing to change the
            saved mix.
          </p>
        )}
        <fieldset
          className="min-w-0 space-y-2 disabled:opacity-60"
          disabled={live || editor.offline}
        >
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              disabled={tracks.length >= maxTracks}
              onClick={() => pick(false)}
            >
              <Plus size={13} />
              Add track
            </Button>
            {!video && (
              <Button
                size="sm"
                variant="ghost"
                disabled={tracks.length >= maxTracks}
                onClick={() => pick(true)}
              >
                <Film size={13} />
                Video
              </Button>
            )}
          </div>
          {tracks.length >= maxTracks && <p>Up to 16 tracks per scene.</p>}
          {tracks.length > 0 && (
            <>
              <div className="space-y-0.5">
                {tracks.map((t) => (
                  <div
                    key={t.id}
                    className={
                      "flex items-center gap-1 rounded " +
                      (t === current ? "bg-ember-500/15 text-ember-300" : "")
                    }
                  >
                    <button
                      type="button"
                      className={choice + " min-w-0 flex-1 text-left"}
                      aria-pressed={t === current}
                      onClick={() => select(t === current ? undefined : t.id)}
                    >
                      {t.video ? (
                        <Film className="shrink-0" size={13} />
                      ) : (
                        <Music2 className="shrink-0" size={13} />
                      )}
                      <span className="truncate" title={t.name}>
                        {t.name}
                      </span>
                      {!trackCut(t, library) && (
                        <span className="text-amber-200">!</span>
                      )}
                    </button>
                    {t.video?.hidden ? (
                      <span className="pr-1 text-[11px] text-ink-300">
                        Hidden
                      </span>
                    ) : t.video && !t.video.audio ? (
                      <span className="pr-1 text-[11px] text-ink-300">
                        Silent
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={icon}
                        disabled={t.video?.locked}
                        aria-label={(t.muted ? "Unmute " : "Mute ") + t.name}
                        aria-pressed={t.muted}
                        onClick={() =>
                          patch(withTrack(scene, { ...t, muted: !t.muted }))
                        }
                      >
                        {t.muted ? (
                          <VolumeX size={14} />
                        ) : (
                          <Volume2 size={14} />
                        )}
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <MixerRange
                label="Master"
                value={scene.master ?? 1}
                change={(master) => patch({ master }, "master")}
                finish={endBurst}
              />
              <InspectorSection
                label="Mix settings"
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
                {(["music", "ambience", "dialogue", "effect"] as const).map(
                  (kind) => {
                    const group = tracks.filter((t) => t.kind === kind);
                    if (group.length < 2) return null;
                    const peak = Math.max(...group.map((t) => t.level));
                    return (
                      <MixerRange
                        key={kind}
                        label={kinds[kind]}
                        value={peak}
                        finish={endBurst}
                        change={(value) =>
                          patch(
                            {
                              tracks: tracks.map((t) =>
                                t.kind === kind
                                  ? {
                                      ...t,
                                      level: peak
                                        ? value * (t.level / peak)
                                        : value,
                                    }
                                  : t,
                              ),
                            },
                            "group-" + kind,
                          )
                        }
                      />
                    );
                  },
                )}
              </InspectorSection>
              <Audition scene={scene} library={library} />
            </>
          )}
          {!live && <SaveMix editor={editor} open={props.open} />}
          {current && (
            <TrackSettings key={current.id} {...props} track={current} />
          )}
        </fieldset>
      </InspectorSection>
    </div>
  );
}
