import { Crosshair } from "lucide-react";
import type { VisualCue } from "@/lib/types";
import { supportsTurnCue } from "./audio/audition-plan";
import { ColorPalette } from "./ColorPalette";
import { InspectorSection } from "./InspectorSection";
import type { Scene, Sources } from "./model";
import { choice, field } from "./scene-style";
import { Seconds } from "./track-controls";
import type { VisualFeature } from "./use-visual-features";
import {
  changePreset,
  defaultWeatherStrength,
  isWeather,
  linkableSounds,
  usesVisualSource,
  weatherLabels,
} from "./visual-cues";
import { CardSource, HighlightSource } from "./VisualCueSource";

type Change = (cue: VisualCue, merge?: string) => void;

function Percent({
  label,
  value,
  change,
  finish,
  min = 0,
  max = 100,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  change: (fraction: number) => void;
  finish: () => void;
}) {
  const percent = Math.round(value * 100);
  return (
    <label className="flex items-center gap-2">
      {label}
      <input
        aria-label={label}
        aria-valuetext={percent + "%"}
        type="range"
        className="min-w-0 flex-1"
        min={min}
        max={max}
        value={percent}
        onChange={(e) => change(e.target.valueAsNumber / 100)}
        onBlur={finish}
        onPointerUp={finish}
      />
      <span className="w-10 text-right tabular-nums">{percent}%</span>
    </label>
  );
}

const strengths = [
  ["Light", 25],
  ["Normal", defaultWeatherStrength],
  ["Heavy", 100],
] as const;

function WeatherStrength({
  cue,
  change,
  finish,
}: {
  cue: VisualCue;
  change: Change;
  finish: () => void;
}) {
  const strength = cue.strength ?? defaultWeatherStrength;
  return (
    <div className="space-y-1.5">
      <Percent
        label="Strength"
        min={1}
        value={strength / 100}
        change={(value) =>
          change({ ...cue, strength: Math.round(value * 100) }, "strength")
        }
        finish={finish}
      />
      <div className="flex gap-1">
        {strengths.map(([label, value]) => (
          <button
            key={label}
            className={choice + " flex-1 bg-ink-800"}
            aria-pressed={strength === value}
            onClick={() => {
              if (strength !== value) change({ ...cue, strength: value });
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {cue.kind === "thunder" && (
        <>
          <label className="flex min-h-8 items-center gap-2">
            <input
              type="checkbox"
              className="accent-ember-400"
              checked={cue.flash ?? true}
              onChange={(event) =>
                change({
                  ...cue,
                  flash: event.target.checked ? undefined : false,
                })
              }
            />
            Screen flash
          </label>
          <p className="text-ink-400">
            Reduced motion skips the flash. Link a sound to a manual cue for the
            rumble.
          </p>
        </>
      )}
    </div>
  );
}

function Trigger({
  scene,
  cue,
  change,
}: {
  scene: Scene;
  cue: VisualCue;
  change: Change;
}) {
  const sounds = linkableSounds(scene);
  const missing =
    cue.trackId && !sounds.some((track) => track.id === cue.trackId);
  const taken = (when: VisualCue["cueEvent"]) =>
    scene.visualCues?.some(
      (other) => other.id !== cue.id && other.cueEvent === when,
    );
  const turns = supportsTurnCue(scene);
  const manual = usesVisualSource(cue.kind);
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
  scene,
  sources,
  rich,
  weatherSettings,
  features,
  problem,
  cue,
  change,
  finish,
  placing,
  place,
}: {
  scene: Scene;
  sources: Sources;
  rich: boolean;
  weatherSettings: boolean;
  features?: VisualFeature[];
  problem?: string;
  cue: VisualCue;
  change: Change;
  finish: () => void;
  placing: boolean;
  place: () => void;
}) {
  const point = cue.center ?? [0.5, 0.5];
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
          <option value="focus">Focus</option>
          <option value="title">Title</option>
          <option value="edge">Edge</option>
          {rich && (
            <>
              <option value="highlight">Map highlight</option>
              <option value="image">Image card</option>
              <option value="portrait">Portrait card</option>
              <option value="rain">{weatherLabels.rain}</option>
              <option value="mist">{weatherLabels.mist}</option>
              {weatherSettings && (
                <option value="thunder">{weatherLabels.thunder}</option>
              )}
            </>
          )}
        </select>
      </label>
      {weatherSettings && isWeather(cue.kind) && (
        <WeatherStrength cue={cue} change={change} finish={finish} />
      )}
      {(cue.kind === "image" || cue.kind === "portrait") && (
        <CardSource cue={cue} sources={sources} change={change} />
      )}
      {cue.kind === "highlight" && (
        <HighlightSource
          scene={scene}
          features={features}
          cue={cue}
          sources={sources}
          change={change}
        />
      )}
      {cue.kind === "title" && (
        <>
          <label className="block space-y-1">
            <span>Player text</span>
            <textarea
              className={field + " block resize-y"}
              rows={2}
              maxLength={200}
              value={cue.text ?? ""}
              placeholder="What players will see"
              onChange={(e) => change({ ...cue, text: e.target.value }, "text")}
              onBlur={finish}
            />
          </label>
          <label className="block space-y-1">
            <span>Position</span>
            <select
              className={field}
              value={cue.placement}
              onChange={(e) =>
                change({
                  ...cue,
                  placement: e.target.value as VisualCue["placement"],
                })
              }
            >
              <option value="top">Top</option>
              <option value="middle">Middle</option>
              <option value="bottom">Bottom</option>
            </select>
          </label>
        </>
      )}
      {problem && (
        <p role="status" className="text-amber-300">
          {problem}
        </p>
      )}
      {cue.kind === "edge" && (
        <label className="block space-y-1">
          <span>Symbol</span>
          <select
            className={field}
            value={cue.icon}
            onChange={(e) =>
              change({ ...cue, icon: e.target.value as VisualCue["icon"] })
            }
          >
            <option value="bell">Bell</option>
            <option value="alert">Alert</option>
            <option value="star">Star</option>
          </select>
        </label>
      )}
      {cue.kind === "focus" && (
        <>
          <button
            className={choice + " w-full bg-ink-800"}
            aria-pressed={placing}
            onClick={place}
          >
            <Crosshair size={14} />{" "}
            {placing ? "Finish placement" : "Place on canvas"}
          </button>
          <Percent
            label="Left"
            value={point[0]}
            change={(x) => change({ ...cue, center: [x, point[1]] }, "left")}
            finish={finish}
          />
          <Percent
            label="Top"
            value={point[1]}
            change={(y) => change({ ...cue, center: [point[0], y] }, "top")}
            finish={finish}
          />
        </>
      )}
      {(cue.kind === "focus" || cue.kind === "highlight") && (
        <>
          <Percent
            label="Radius"
            value={cue.radius ?? 0.12}
            min={3}
            max={50}
            change={(radius) => change({ ...cue, radius }, "radius")}
            finish={finish}
          />
          <p className="text-ink-400">
            {cue.kind === "focus"
              ? "Fixed to the picture. Moving the map clears the ring."
              : "Each trigger finds the detail in the current map view."}
          </p>
        </>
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
          min={1000}
          max={30000}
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
