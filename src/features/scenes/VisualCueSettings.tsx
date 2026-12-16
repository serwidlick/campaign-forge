import type { VisualCue } from "@/lib/types";
import { supportsTurnCue } from "./audio/audition-plan";
import { ColorPalette } from "./ColorPalette";
import { InspectorSection } from "./InspectorSection";
import type { Scene } from "./model";
import { choice, field } from "./scene-style";
import { Seconds } from "./track-controls";
import { linkableSounds } from "./visual-cues";
import {
  changePreset,
  visualPresets,
  visualPreset,
  visualSettings,
} from "./visual-presets";
import { VisualCueFields, type VisualFieldProps } from "./VisualCueFields";

function Trigger({
  scene,
  cue,
  change,
}: {
  scene: Scene;
  cue: VisualCue;
  change: VisualFieldProps["change"];
}) {
  const sounds = linkableSounds(scene);
  const missing =
    cue.trackId && !sounds.some((track) => track.id === cue.trackId);
  const taken = (when: VisualCue["cueEvent"]) =>
    scene.visualCues?.some(
      (other) => other.id !== cue.id && other.cueEvent === when,
    );
  const turns = supportsTurnCue(scene);
  const manual = visualPreset(cue.kind)?.usesSource;
  return (
    <>
      {manual ? (
        <p className="text-ink-400">
          Manual trigger · Checks sharing each time you play.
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
              Public turn change{taken("turn") && " · used"}
            </option>
          </select>
        </label>
      )}
      {!manual && !turns && !cue.trackId && (
        <p className="text-ink-400">Turn cues need one visible turn order.</p>
      )}
      {!cue.cueEvent && (
        <label className="block space-y-1">
          <span>Play sound with this cue</span>
          <select
            className={field}
            value={cue.trackId ?? ""}
            disabled={!sounds.length && !cue.trackId}
            onChange={(e) =>
              change({ ...cue, trackId: e.target.value || undefined })
            }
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
          </select>
        </label>
      )}
      {missing ? (
        <p className="text-amber-300">
          Choose a manual sound that plays once with no delay, or switch to
          Visual only.
        </p>
      ) : cue.trackId ? (
        !manual && (
          <p className="text-ink-400">
            Remove the sound to use an automatic trigger.
          </p>
        )
      ) : (
        !cue.cueEvent && (
          <p className="text-ink-400">
            Link a manual sound that plays once with no delay.
          </p>
        )
      )}
    </>
  );
}

export function VisualCueSettings({
  problem,
  ...props
}: VisualFieldProps & { problem?: string }) {
  const { cue, change, finish, scene, version } = props;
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
      <label className="block space-y-1">
        <span>Visual type</span>
        <select
          className={field}
          value={cue.kind}
          onChange={(e) =>
            change(changePreset(cue, e.target.value as VisualCue["kind"]))
          }
        >
          {visualPresets.map(
            (p) =>
              p.version <= version && (
                <option key={p.kind} value={p.kind}>
                  {p.label}
                </option>
              ),
          )}
        </select>
      </label>
      <VisualCueFields {...props} />
      {problem && (
        <p role="status" className="text-amber-300">
          {problem}
        </p>
      )}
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
      <Trigger scene={scene} cue={cue} change={change} />
    </div>
  );
}
