import type { EffectLayer, ParticleSettings, VisualCue } from "@/lib/types";
import type { Sources } from "../model";
import { CardSource } from "../VisualCueSource";
import { field } from "../scene-style";
import { visualSettings } from "../visual-presets";
import { drawingNames, editLayers, newLayer } from "./recipes";

const title = (value: string) => value[0]!.toUpperCase() + value.slice(1);

export function Hue({
  color,
  change,
  label = "Colour",
}: {
  color: string;
  change: (color: string) => void;
  label?: string;
}) {
  return (
    <label className="inline-flex items-center gap-2 text-xs text-ink-300">
      {label}
      <span className="inline-flex h-8 items-center gap-2 rounded-md border border-ink-700 bg-ink-950 px-2 font-mono text-[11px] uppercase text-ink-200">
        <input
          aria-label={label}
          type="color"
          value={color}
          onChange={(event) => change(event.target.value)}
          className="size-5 cursor-pointer rounded-full border-0 bg-transparent p-0 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-white/30 [&::-webkit-color-swatch-wrapper]:p-0"
        />
        {color}
      </span>
    </label>
  );
}

function Slider({
  label,
  value,
  change,
  range = visualSettings.strength,
}: {
  label: string;
  value: number;
  change: (next: number) => void;
  range?: { min: number; max: number };
}) {
  return (
    <label className="flex min-h-8 items-center gap-2">
      <span className="w-14">{label}</span>
      <input
        className="min-w-0 flex-1 accent-ember-400"
        type="range"
        aria-label={label}
        aria-valuetext={value + "%"}
        value={value}
        min={range.min}
        max={range.max}
        onChange={(event) => change(event.target.valueAsNumber)}
      />
      <span className="w-10 text-right tabular-nums">{value}%</span>
    </label>
  );
}

function Particles({
  layer,
  change,
}: {
  layer: ParticleSettings;
  change: (patch: Partial<ParticleSettings>) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <label>
          Shape
          <select
            className={field + " mt-1 capitalize"}
            value={layer.shape}
            onChange={(event) =>
              change({ shape: event.target.value as ParticleSettings["shape"] })
            }
          >
            {visualSettings.recipe.shapes.map((shape) => (
              <option key={shape} value={shape}>
                {title(shape)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Motion
          <select
            className={field + " mt-1 capitalize"}
            value={layer.motion}
            onChange={(event) =>
              change({
                motion: event.target.value as ParticleSettings["motion"],
              })
            }
          >
            {visualSettings.recipe.motions.map((motion) => (
              <option key={motion} value={motion}>
                {title(motion)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {(["density", "speed", "size", "drift"] as const).map((key) => (
        <Slider
          key={key}
          label={title(key)}
          value={layer[key]}
          change={(value) => change({ [key]: value })}
          range={
            key === "drift"
              ? visualSettings.recipe.drift
              : visualSettings.strength
          }
        />
      ))}
    </>
  );
}

export function EffectAppearance({
  cue,
  change,
  sources,
  creating,
}: {
  cue: VisualCue;
  change: (next: VisualCue) => void;
  sources: Sources;
  creating: boolean;
}) {
  if (!cue.recipe) return null;
  const { layers } = cue.recipe;
  const multiple = layers.length > 1;
  const onlyVisible = layers.filter((part) => !part.hidden).length === 1;
  // A recipe needs a visible drawing. Preserve the order and visibility
  // of every other part when the GM removes the campaign image.
  const needsParticles = layers.every(
    (part) => part.hidden || part.renderer === "artwork",
  );
  function unlinkArtwork() {
    const next = needsParticles
      ? layers.map((part) =>
          part.renderer === "artwork" ? newLayer("particles") : part,
        )
      : layers.filter((part) => part.renderer !== "artwork");
    change(editLayers(cue, next));
  }
  const replace = (next: EffectLayer) =>
    change(
      editLayers(
        cue,
        layers.map((part) => (part.id === next.id ? next : part)),
      ),
    );
  return (
    <section
      className="space-y-2 text-xs text-ink-300"
      aria-label="Effect appearance"
    >
      {layers.map((part, i) => (
        <fieldset
          key={part.id}
          className="min-w-0 space-y-1 rounded-lg bg-ink-950/60 p-3"
        >
          {multiple && (
            <label className="mb-2 flex items-center gap-2 text-ink-100">
              <input
                type="checkbox"
                checked={!part.hidden}
                disabled={!part.hidden && onlyVisible}
                onChange={(e) =>
                  replace({ ...part, hidden: !e.target.checked || undefined })
                }
              />
              {drawingNames[part.renderer]} {i + 1}
            </label>
          )}
          {multiple && part.renderer !== "artwork" && (
            <div className="flex flex-wrap items-center justify-between gap-1">
              <Hue
                label={drawingNames[part.renderer] + " colour"}
                color={part.color ?? cue.color}
                change={(color) => replace({ ...part, color })}
              />
              {part.color && (
                <button
                  className="text-ember-300 hover:underline"
                  onClick={() => replace({ ...part, color: undefined })}
                >
                  Use main
                </button>
              )}
            </div>
          )}
          {part.renderer === "artwork" && (
            <>
              <CardSource cue={cue} change={change} sources={sources} />
              {!creating && (
                <button
                  type="button"
                  className="min-h-8 text-ember-300 hover:underline"
                  onClick={unlinkArtwork}
                >
                  {needsParticles
                    ? "Replace artwork with particles"
                    : "Remove artwork"}
                </button>
              )}
            </>
          )}
          {part.renderer === "particles" ? (
            <Particles
              layer={part}
              change={(patch) => replace({ ...part, ...patch })}
            />
          ) : (
            <Slider
              label="Opacity"
              value={part.opacity}
              change={(opacity) => replace({ ...part, opacity })}
            />
          )}
        </fieldset>
      ))}
    </section>
  );
}
