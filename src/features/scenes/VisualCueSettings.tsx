import type { VisualCue } from "@/lib/types";
import { supportsTurnCue } from "./audio/audition-plan";
import { cueTrackLimit } from "./audio/groups";
import { ColorPalette } from "./ColorPalette";
import { InspectorSection } from "./InspectorSection";
import { availableTakes, type Take } from "./media-model";
import type { Library } from "./model";
import { choice, field } from "./scene-style";
import { Seconds } from "./track-controls";
import { linkableSounds } from "./visual-cues";
import { visualPreset, visualSettings } from "./visual-presets";
import { VisualCueFields, type VisualFieldProps } from "./VisualCueFields";

type CueAudio = {
  builtInSounds?: Library["builtInSounds"];
  addSound: (take: Take) => void;
};

type TriggerProps = CueAudio &
  Pick<VisualFieldProps, "scene" | "cue" | "change">;

function Trigger(props: TriggerProps) {
  const { cue, scene, change } = props;
  const taken = (when: VisualCue["cueEvent"]) =>
    scene.visualCues?.some(
      (other) => other.id !== cue.id && other.cueEvent === when,
    );
  const turns = supportsTurnCue(scene);
  const manualOnly = visualPreset(cue.kind)?.usesSource || !!cue.recipe;
  return (
    <>
      {manualOnly ? (
        <p className="text-ink-400">
          {cue.recipe
            ? "Atmospheres use a manual trigger."
            : "Manual trigger · Checks sharing each time you play."}
        </p>
      ) : (
        <label className="block space-y-1">
          <span>Trigger</span>
          <select
            className={field}
            value={cue.cueEvent ?? ""}
            disabled={!!cue.trackId}
            onChange={(e) =>
              change({
                ...cue,
                cueEvent: (e.target.value ||
                  undefined) as VisualCue["cueEvent"],
              })
            }
          >
            <option value="">Manual</option>
            <option disabled={taken("show")} value="show">
              On Show{taken("show") && " · used"}
            </option>
            <option disabled={!turns || taken("turn")} value="turn">
              Public turn change
              {!turns
                ? " · needs one visible turn order"
                : taken("turn")
                  ? " · used"
                  : ""}
            </option>
          </select>
        </label>
      )}
      <SoundLink {...props} />
    </>
  );
}

function SoundLink({
  scene,
  cue,
  change,
  builtInSounds,
  addSound,
}: TriggerProps) {
  const sounds = linkableSounds(scene);
  // Reuse an eligible scene track when it already exists. An automatic
  // loop of the same recording must keep playing independently.
  const available = availableTakes({ clips: builtInSounds }, false).filter(
    ({ clip, cut }) =>
      !sounds.some((t) => t.clipId === clip.id && t.cutId === cut.id),
  );
  const limit = available.length ? cueTrackLimit(scene) : undefined;
  const missing =
    cue.trackId && !sounds.some((track) => track.id === cue.trackId);
  function selectSound(id: string) {
    if (cue.cueEvent) return;
    if (id.startsWith("add:")) {
      const take = available.find(({ cut }) => "add:" + cut.id === id);
      if (take && !limit) addSound(take);
    } else change({ ...cue, trackId: id || undefined });
  }
  return (
    <>
      <label className="block space-y-1">
        <span>Play sound with this cue</span>
        <select
          className={field}
          value={cue.trackId ?? ""}
          disabled={
            !!cue.cueEvent ||
            (!sounds.length && !cue.trackId && (!available.length || !!limit))
          }
          onChange={(e) => selectSound(e.target.value)}
        >
          <option value="">Visual only</option>
          {missing && (
            <option value={cue.trackId!} disabled>
              Sound unavailable
            </option>
          )}
          {sounds.map((track, index) => (
            <option key={track.id} value={track.id}>
              {index + 1} · {track.name}
            </option>
          ))}
          {!!available.length && (
            <optgroup label="Built-in sounds" disabled={!!limit}>
              {available.map(({ clip, cut }) => (
                <option key={cut.id} value={"add:" + cut.id}>
                  Add {clip.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <div className="min-h-8 text-ink-400">
        {cue.cueEvent ? (
          "Choose Manual to link a sound."
        ) : missing ? (
          <p className="text-amber-300">
            Choose another manual sound or switch to Visual only.
          </p>
        ) : limit ? (
          <p className="text-amber-300">{limit}</p>
        ) : cue.trackId ? (
          visualPreset(cue.kind)?.usesSource || cue.recipe ? (
            "Plays once and stops with the visual."
          ) : (
            "Choose Visual only to enable automatic triggers."
          )
        ) : available.length ? (
          "Choose a track or add a built-in sound to Audio."
        ) : (
          "Link a manual sound that plays once with no delay."
        )}
      </div>
    </>
  );
}

export function VisualCueSettings({
  builtInSounds,
  addSound,
  browse,
  canSave,
  ...props
}: VisualFieldProps &
  CueAudio & {
    browse: (intent?: "layers" | "save") => void;
    canSave: boolean;
  }) {
  const { cue, change, finish, scene } = props;
  return (
    <div className="min-w-0 space-y-2.5 text-ink-300">
      <label className="block space-y-1">
        <span>GM name</span>
        <input
          className={field}
          value={cue.name}
          maxLength={160}
          onChange={(e) => change({ ...cue, name: e.target.value }, "name")}
          onBlur={finish}
        />
      </label>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate">
            {visualPreset(cue.kind)?.label}
            {cue.recipe
              ? " · " +
                cue.recipe.layers.length +
                (cue.recipe.layers.length === 1 ? " layer" : " layers")
              : ""}
          </span>
          <button
            className={choice + " min-h-8 bg-ink-800"}
            onClick={() => browse()}
          >
            Change effect
          </button>
        </div>
        {cue.recipe && (
          <button
            className={choice + " w-full bg-ink-800"}
            onClick={() => browse("layers")}
          >
            Edit layers
          </button>
        )}
        {canSave && (
          <button
            className={choice + " w-full text-ember-300"}
            onClick={() => browse("save")}
          >
            Save to My effects
          </button>
        )}
      </div>
      <VisualCueFields {...props} />
      <InspectorSection
        label="Colour"
        tools={
          <span
            className="size-4 rounded-full ring-1 ring-white/50"
            style={{ backgroundColor: cue.color }}
          />
        }
      >
        <ColorPalette
          label="Custom cue colour"
          color={cue.color}
          choose={(_, color) => change({ ...cue, color })}
        />
      </InspectorSection>
      <div className="space-y-1.5">
        <Seconds
          label="Duration"
          ms={cue.durationMs}
          min={visualSettings.durationMs.min}
          max={visualSettings.durationMs.max}
          change={(durationMs) => change({ ...cue, durationMs }, "duration")}
          finish={finish}
        />
        <div className="flex gap-1">
          {[2, 4, 8].map((seconds) => (
            <button
              className={choice + " flex-1 bg-ink-800"}
              key={seconds}
              aria-pressed={cue.durationMs === seconds * 1000}
              onClick={() => change({ ...cue, durationMs: seconds * 1000 })}
            >
              {seconds} s
            </button>
          ))}
        </div>
      </div>
      <Trigger
        scene={scene}
        cue={cue}
        change={change}
        builtInSounds={builtInSounds}
        addSound={addSound}
      />
    </div>
  );
}
