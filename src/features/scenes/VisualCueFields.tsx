import { Crosshair } from "lucide-react";
import type { ComponentType } from "react";
import type { VisualCue } from "@/lib/types";
import type { Scene, Sources } from "./model";
import { choice, field } from "./scene-style";
import type { VisualFeature } from "./use-visual-features";
import {
  defaultWeatherStrength,
  weatherSettingsVersion,
  visualPreset,
  visualSettings,
  type VisualFamily,
} from "./visual-presets";
import { CardSource, HighlightSource } from "./VisualCueSource";

export type VisualFieldProps = {
  scene: Scene;
  sources: Sources;
  version: number;
  features?: VisualFeature[];
  cue: VisualCue;
  change: (cue: VisualCue, merge?: string) => void;
  finish: () => void;
  placing: boolean;
  place: () => void;
};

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
  ["Heavy", visualSettings.strength.max],
] as const;

function WeatherFields({ cue, change, finish, version }: VisualFieldProps) {
  if (version < weatherSettingsVersion) return null;
  const strength = cue.strength ?? defaultWeatherStrength;
  return (
    <div className="space-y-1.5">
      <Percent
        label="Strength"
        min={visualSettings.strength.min}
        max={visualSettings.strength.max}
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
      {visualPreset(cue.kind)?.flash && (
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
            Reduced motion skips the flash. Manual cues can also play a linked
            sound.
          </p>
        </>
      )}
    </div>
  );
}

function TitleFields({ cue, change, finish }: VisualFieldProps) {
  return (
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
  );
}

function EdgeFields({ cue, change }: VisualFieldProps) {
  return (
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
  );
}

function Radius({ cue, change, finish }: VisualFieldProps) {
  return (
    <>
      <Percent
        label="Radius"
        value={cue.radius ?? visualSettings.radius.default}
        min={visualSettings.radius.min * 100}
        max={visualSettings.radius.max * 100}
        change={(radius) => change({ ...cue, radius }, "radius")}
        finish={finish}
      />
      <p className="text-ink-400">
        {visualPreset(cue.kind)?.family === "focus"
          ? "The ring stays in the same spot on screen as you move the map."
          : "The ring follows the detail while it’s in view."}
      </p>
    </>
  );
}

function FocusFields(props: VisualFieldProps) {
  const { cue, change, finish, placing, place } = props;
  const point = cue.center ?? [0.5, 0.5];
  return (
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
      <Radius {...props} />
    </>
  );
}

function HighlightFields(props: VisualFieldProps) {
  return (
    <>
      <HighlightSource {...props} />
      <Radius {...props} />
    </>
  );
}

// Every family has one editor, regardless of the number of renderer variants.
const fields = {
  title: TitleFields,
  edge: EdgeFields,
  focus: FocusFields,
  highlight: HighlightFields,
  card: CardSource,
  weather: WeatherFields,
} satisfies Record<VisualFamily, ComponentType<VisualFieldProps>>;

export function VisualCueFields(props: VisualFieldProps) {
  const preset = visualPreset(props.cue.kind);
  if (!preset) return null;
  const Fields = fields[preset.family];
  return <Fields {...props} />;
}
