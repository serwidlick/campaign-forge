import { AudioLines, Film, Replace, Trash2 } from "lucide-react";
import { useState, type RefObject } from "react";
import { Button } from "@/components/Button";
import { moveToGroup } from "./audio/groups";
import { supportsTurnCue } from "./audio/audition-plan";
import { InspectorSection } from "./InspectorSection";
import { channelLabel } from "./channel-label";
import type { LayerIdentity } from "./layer-names";
import { cutLabel, trackCut, withoutTrack, withTrack } from "./media-model";
import { lowersDuringCues, type Scene, type SceneTrack } from "./model";
import { choice, field, icon } from "./scene-style";
import { LevelPercent, MixerRange, Seconds } from "./track-controls";
import type { useScenes } from "./use-scenes";
import { VideoInspector, VideoOrder } from "./VideoInspector";

export interface TrackProps {
  editor: ReturnType<typeof useScenes>;
  replace: (track: SceneTrack) => void;
}

type Settings = TrackProps & { track: SceneTrack } & (
    | {
        visual: {
          identity: LayerIdentity;
          live: boolean;
          player: RefObject<HTMLVideoElement | null>;
          editSoundtrack: () => void;
        };
        editVideo?: never;
      }
    | {
        visual?: never;
        editVideo: () => void;
      }
  );

function CueStart({
  scene,
  value,
  change,
}: {
  scene: Scene;
  value: SceneTrack["cueEvent"];
  change: (value: SceneTrack["cueEvent"]) => void;
}) {
  const turnOrder = supportsTurnCue(scene);
  return (
    <div className="space-y-1">
      <label className="block space-y-1">
        <span>Cue trigger</span>
        <select
          className={field}
          value={value ?? ""}
          onChange={(e) => {
            const event = e.target.value;
            change(event === "show" || event === "turn" ? event : undefined);
          }}
        >
          <option value="">Manual only</option>
          <option value="show">On Show</option>
          <option value="turn" disabled={!turnOrder}>
            Public turn change
          </option>
        </select>
      </label>
      <p className="text-ink-300">
        {value === "show"
          ? "Plays once on Show. Trigger again in Now playing."
          : !turnOrder
            ? "Manual only. Show one turn order layer to enable turn cues."
            : value === "turn"
              ? "Plays when the active public turn changes after Show. You can also trigger it manually."
              : "Trigger this cue in Now playing."}
      </p>
    </div>
  );
}

function LoopGap({
  track,
  custom,
  update,
  finish,
}: {
  track: SceneTrack;
  custom: boolean;
  update: (change: Partial<SceneTrack>, key?: string) => void;
  finish: () => void;
}) {
  const gap = track.loopGapMs;
  return (
    <div className="space-y-1.5">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className="accent-ember-400"
          checked={!!gap}
          onChange={(e) =>
            update(
              e.target.checked
                ? {
                    loopGapMs: [5000, 15000],
                    loopStartMs: null,
                    loopEndMs: null,
                  }
                : { loopGapMs: undefined },
            )
          }
        />
        Pause between loops
      </label>
      {gap ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Seconds
              label="Min pause"
              ms={gap[0]}
              min={1000}
              max={gap[1]}
              change={(min) => update({ loopGapMs: [min, gap[1]] }, "min-gap")}
              finish={finish}
            />
            <Seconds
              label="Max pause"
              ms={gap[1]}
              min={gap[0]}
              max={3600000}
              change={(max) => update({ loopGapMs: [gap[0], max] }, "max-gap")}
              finish={finish}
            />
          </div>
          <p className="text-ink-300">
            {gap[0] === gap[1]
              ? "Same pause after each full clip."
              : "Random pause after each full clip."}
          </p>
        </>
      ) : (
        custom && (
          <p className="text-amber-200">
            Enabling pauses clears the custom loop range.
          </p>
        )
      )}
    </div>
  );
}

export function TrackInspector({
  track,
  editor,
  replace,
  visual,
  editVideo,
}: Settings) {
  const { scene, patch, endBurst, library } = editor;
  const [editing, setEditing] = useState<string>();
  const cut = trackCut(track, library);
  const duration = cut ? cut.endMs - cut.startMs : 0;
  const video = track.video;
  const audible = !visual && (!video || (video.audio && !video.hidden));
  const linked = !!video && !visual;
  const group = scene.audioGroups?.find((g) => g.id === track.groupId);
  const queued = group?.mode === "playlist";
  const cue = group?.mode === "cues";
  const supportsGap = group?.mode === "together";
  const looping = cue ? track.repeatUntilStopped : !queued && track.loop;
  const customLoop =
    !!track.loopStartMs ||
    (track.loopEndMs != null && track.loopEndMs !== duration);
  function update(
    change: Partial<SceneTrack>,
    merge: boolean | string = false,
  ) {
    patch(
      withTrack(scene, { ...track, ...change }),
      typeof merge === "string" ? track.id + merge : merge,
    );
  }
  const loopRange = looping &&
    !!duration &&
    !(supportsGap && track.loopGapMs) && (
      <InspectorSection
        label="Loop range"
        initiallyOpen={customLoop && !video}
        value={customLoop ? "Custom" : "Whole clip"}
      >
        {track.loopGapMs && (
          <p className="text-amber-200">
            Changing the range clears the pause saved for Together.
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Seconds
            label="Loop from"
            ms={track.loopStartMs ?? 0}
            max={(track.loopEndMs ?? duration) - 1}
            change={(loopStartMs) =>
              update({ loopStartMs, loopGapMs: undefined }, "loop-in")
            }
            finish={endBurst}
          />
          <Seconds
            label="Loop to"
            ms={track.loopEndMs ?? duration}
            min={(track.loopStartMs ?? 0) + 1}
            max={duration}
            change={(loopEndMs) =>
              update({ loopEndMs, loopGapMs: undefined }, "loop-out")
            }
            finish={endBurst}
          />
        </div>
      </InspectorSection>
    );
  const retrigger = cue && !video && !track.repeatUntilStopped && (
    <label className="block space-y-1">
      <span>When triggered again</span>
      <select
        className={field}
        value={track.overlap ? "overlap" : "restart"}
        onChange={(e) => update({ overlap: e.target.value === "overlap" })}
      >
        <option value="restart">Restart</option>
        <option value="overlap">Overlap</option>
      </select>
    </label>
  );
  const playback = cue ? (
    <>
      <CueStart
        scene={scene}
        value={track.cueEvent}
        change={(cueEvent) =>
          update({
            cueEvent,
            repeatUntilStopped: cueEvent ? undefined : track.repeatUntilStopped,
          })
        }
      />
      {!track.cueEvent && (
        <label className="flex items-center gap-2">
          <input
            className="accent-ember-400"
            type="checkbox"
            checked={!!track.repeatUntilStopped}
            onChange={(e) =>
              update({
                repeatUntilStopped: e.target.checked || undefined,
                overlap: e.target.checked ? false : track.overlap,
              })
            }
          />{" "}
          Repeat until stopped
        </label>
      )}
      {loopRange}
      {retrigger}
    </>
  ) : (
    <>
      {video ? (
        <div className="grid grid-cols-2 gap-2">
          <label>
            Speed
            <select
              className={field + " mt-1"}
              value={video.rate}
              onChange={(e) =>
                update({ video: { ...video, rate: Number(e.target.value) } })
              }
            >
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </select>
          </label>
          <label>
            At end
            <select
              className={field + " mt-1"}
              value={track.loop ? "loop" : video.end}
              onChange={(e) => {
                const end = e.target.value;
                if (end === "loop") update({ loop: true });
                else if (end === "hold" || end === "poster" || end === "blank")
                  update({ loop: false, video: { ...video, end } });
              }}
            >
              <option value="loop">Loop</option>
              <option value="hold">Hold</option>
              <option value="poster">Poster</option>
              <option value="blank">Blank</option>
            </select>
          </label>
        </div>
      ) : (
        !queued && (
          <label className="flex items-center gap-2">
            <input
              className="accent-ember-400"
              type="checkbox"
              checked={track.loop}
              onChange={(e) =>
                update(
                  e.target.checked
                    ? { loop: true }
                    : { loop: false, loopGapMs: undefined },
                )
              }
            />
            Loop
          </label>
        )
      )}
      {supportsGap && track.loop && (
        <LoopGap
          track={track}
          custom={customLoop}
          update={update}
          finish={endBurst}
        />
      )}
      {loopRange}
      {!queued && !video && (
        <label
          className="flex items-center gap-2"
          title="Keep playing from the same point when the next scene also uses this recording."
        >
          <input
            type="checkbox"
            className="accent-ember-400"
            checked={!!track.continueOnShow}
            onChange={(e) => update({ continueOnShow: e.target.checked })}
          />
          Continue into the next scene
        </label>
      )}
      {!video && (
        <label
          className="flex items-center gap-2"
          title="Turn this track down while a cue from a group set to lower tracks plays, or while Duck is on in Now playing."
        >
          <input
            type="checkbox"
            className="accent-ember-400"
            checked={lowersDuringCues(track)}
            onChange={(e) => update({ lowerDuringCues: e.target.checked })}
          />
          Lower during cues
        </label>
      )}
    </>
  );
  // In the Audio tab the rarely changed settings share one closed section.
  const advanced = audible && !linked && !visual;
  const pan = (
    <MixerRange
      label="Pan"
      pan
      value={track.pan}
      change={(pan) => update({ pan }, "pan")}
      finish={endBurst}
    />
  );
  return (
    <fieldset
      disabled={visual?.live || editor.offline}
      className={
        "min-w-0 px-3 text-xs disabled:opacity-60 " +
        (visual ? "space-y-1.5 pb-2" : "space-y-3 border-t border-ink-800 py-3")
      }
    >
      {linked ? (
        <div className="space-y-2">
          <span className="text-ink-300">Linked video soundtrack</span>
          <div className="truncate font-semibold" title={track.name}>
            {channelLabel(scene, track)}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="border border-ink-700"
            onClick={editVideo}
          >
            <Film size={14} /> Edit video
          </Button>
          {video.hidden && (
            <p className="text-ink-300">
              Reveal the video in Scene to hear its sound.
            </p>
          )}
          {video.locked && (
            <p className="text-ink-300">
              Unlock the video in Scene to edit this channel.
            </p>
          )}
          {cut && cut.audioTrack == null && (
            <p className="text-ink-300">This video has no soundtrack.</p>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between gap-1">
          <span
            className="mr-auto shrink-0 font-semibold"
            title={visual?.identity.title}
          >
            {visual?.identity.type ?? (video ? "Video" : "Track")}
          </span>
          {visual && scene.tracks && (
            <VideoOrder
              track={track}
              tracks={scene.tracks}
              change={(tracks) => patch({ tracks })}
            />
          )}
          <button
            type="button"
            className={choice + " @max-[15rem]:px-1"}
            disabled={video?.locked}
            onClick={() => replace(track)}
          >
            <Replace size={13} className="@max-[15rem]:hidden" />
            {cut ? "Replace" : "Relink"}
          </button>
          <button
            type="button"
            className={icon + " text-red-300"}
            aria-label="Remove track"
            title="Remove track"
            disabled={video?.locked}
            onClick={() => {
              patch(withoutTrack(scene, track.id));
              if (visual) editor.setSelected();
            }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      )}
      {cut ? (
        <p className="truncate text-[11px] text-ink-300" title={cutLabel(cut)}>
          {cutLabel(cut)}
        </p>
      ) : (
        <p className="text-amber-200">
          This copy is missing or private. Relink or enable it in Media.
        </p>
      )}
      {!linked && (
        <label className="block space-y-1">
          <span className={visual ? "sr-only" : undefined}>
            {cue ? "Soundboard name" : "Track name"}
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
      )}
      {group && !visual && (
        <label className="block space-y-1">
          <span>Move to group</span>
          <select
            className={field}
            value={group.id}
            onChange={(e) => {
              patch(moveToGroup(scene, track.id, e.target.value));
            }}
          >
            {scene.audioGroups?.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {video && cut?.audioTrack != null && (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              className="accent-ember-400"
              checked={video.audio}
              disabled={video.locked}
              onChange={(e) =>
                update({ video: { ...video, audio: e.target.checked } })
              }
            />
            Include soundtrack
          </label>
          {visual && (
            <button
              type="button"
              disabled={editor.invalid}
              className={choice + " text-ember-300"}
              aria-label="Edit soundtrack"
              title="Edit soundtrack in Audio"
              onClick={visual.editSoundtrack}
            >
              <AudioLines size={14} />{" "}
              <span className="@max-[15rem]:sr-only">Audio</span>
            </button>
          )}
        </div>
      )}
      {video && visual && (
        <VideoInspector
          player={visual.player}
          video={video}
          track={track}
          invalid={editor.setInvalid}
          finish={endBurst}
          cut={cut}
          update={(opts, merge) =>
            update({ video: { ...video, ...opts } }, merge)
          }
        >
          <label className="flex items-center gap-2">
            <span>Start</span>
            <select
              aria-label="Track start"
              className={field}
              value={track.manual ? "manual" : "show"}
              onChange={(e) => update({ manual: e.target.value === "manual" })}
            >
              <option value="show">Start on Show</option>
              <option value="manual">Manual</option>
            </select>
          </label>
          {playback}
        </VideoInspector>
      )}
      <fieldset
        disabled={video?.locked}
        className="min-w-0 space-y-2 disabled:opacity-60"
      >
        {!linked && !visual && playback}
        {audible && !visual && (
          <div className="flex items-center justify-between gap-2">
            <span>Level</span>
            <LevelPercent
              label={"Level · " + channelLabel(scene, track)}
              value={track.level}
              change={(level) => update({ level }, "level")}
              finish={endBurst}
            />
          </div>
        )}
        {audible && !advanced && pan}
        {(audible || visual) && (
          <InspectorSection
            label={linked ? "Fades" : advanced ? "Advanced" : "Timing"}
            value={
              linked
                ? undefined
                : [
                    advanced && track.pan && "Pan",
                    track.delayMs
                      ? track.delayMs / 1000 + "s delay"
                      : !advanced && "No delay",
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Pan, fades, delay"
            }
          >
            {advanced && pan}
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
            {!linked && (
              <Seconds
                label={queued ? "Delay before track" : "Delay"}
                ms={track.delayMs}
                max={3_600_000}
                change={(delayMs) => update({ delayMs }, "delay")}
                finish={endBurst}
              />
            )}
          </InspectorSection>
        )}
      </fieldset>
    </fieldset>
  );
}
