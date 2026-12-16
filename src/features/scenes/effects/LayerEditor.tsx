import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Plus,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import type { EffectLayer, ParticleSettings, VisualCue } from "@/lib/types";
import type { Sources } from "../model";
import { itemId } from "../scene-id";
import { CardSource } from "../VisualCueSource";
import { field, icon } from "../scene-style";
import { visualSettings } from "../visual-presets";
import { editLayers, hasArtwork, newLayer } from "./recipes";

type Renderer = EffectLayer["renderer"];
const names: Record<Renderer, string> = {
  particles: "Particles",
  mist: "Mist",
  vignette: "Vignette",
  artwork: "Artwork",
};
const title = (value: string) => value[0]!.toUpperCase() + value.slice(1);
const action = icon + " min-h-8 min-w-8";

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

export function LayerEditor({
  cue,
  change,
  version,
  sources,
}: {
  cue: VisualCue;
  change: (next: VisualCue) => void;
  version: number;
  sources: Sources;
}) {
  const [active, setActive] = useState<string>();
  const [add, setAdd] = useState(false);
  if (!cue.recipe) return null;
  const { layers } = cue.recipe;
  const full = layers.length >= visualSettings.recipe.maxLayers;
  const onlyVisible = layers.filter((layer) => !layer.hidden).length === 1;
  const selected = layers.find((layer) => layer.id === active) ?? layers[0]!;
  const update = (next: EffectLayer[]) => change(editLayers(cue, next));
  const replace = (next: EffectLayer) =>
    update(layers.map((layer) => (layer.id === next.id ? next : layer)));
  function insert(layer: EffectLayer, at = layers.length) {
    const next = [...layers];
    next.splice(at, 0, layer);
    update(next);
    setActive(layer.id);
    setAdd(false);
  }
  function move(index: number, to: number) {
    const next = [...layers];
    next.splice(to, 0, ...next.splice(index, 1));
    update(next);
  }
  return (
    <section
      className="space-y-2 text-xs text-ink-300"
      aria-label="Effect layers"
    >
      <div className="flex items-center justify-between gap-1">
        <h4 className="font-semibold text-ink-100">
          Layers{" "}
          <span className="font-normal text-ink-400">· Back to front</span>
        </h4>
        {version >= 10 && (
          <button
            className={action + " gap-1 text-ember-300"}
            onClick={() => setAdd(!add)}
            aria-expanded={add}
            data-layer-add
            disabled={full}
          >
            <Plus size={14} /> Add layer
          </button>
        )}
      </div>
      {add && !full && (
        <div className="flex flex-wrap gap-1 rounded-md border border-ink-700 p-1">
          {(Object.keys(names) as Renderer[]).map((key) => (
            <button
              key={key}
              className={action + " px-2"}
              disabled={key === "artwork" && (version < 11 || hasArtwork(cue))}
              onClick={() => insert(newLayer(key))}
            >
              {names[key]}
            </button>
          ))}
        </div>
      )}
      {version >= 10 && (
        <ol className="divide-y divide-ink-800 overflow-hidden rounded-lg border border-ink-700">
          {layers.map((layer, i) => {
            const visible = !layer.hidden;
            const show = visible ? "Hide" : "Show";
            const last = visible && onlyVisible;
            return (
              <li
                key={layer.id}
                className={
                  "flex items-center px-1 py-0.5 " +
                  (selected === layer ? "bg-ember-500/10" : "bg-ink-950")
                }
              >
                <button
                  aria-pressed={selected === layer}
                  onClick={() => setActive(layer.id)}
                  className={
                    "flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left aria-pressed:text-ember-300 " +
                    (visible ? "" : "opacity-60")
                  }
                >
                  <span
                    className="size-2.5 shrink-0 rounded-full ring-1 ring-white/20"
                    style={{ backgroundColor: layer.color ?? cue.color }}
                  />
                  <span className="truncate">
                    {i + 1} · {names[layer.renderer]}
                  </span>
                </button>
                <button
                  className={action}
                  title={last ? "Keep one layer visible" : show}
                  aria-label={show + " layer " + (i + 1)}
                  disabled={last}
                  onClick={() =>
                    replace({ ...layer, hidden: visible || undefined })
                  }
                >
                  {visible ? <Eye size={14} /> : <EyeOff size={14} />}
                </button>
                <button
                  className={action}
                  title="Move back"
                  aria-label={"Move layer " + (i + 1) + " back"}
                  disabled={!i}
                  onClick={() => move(i, i - 1)}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  className={action}
                  title="Move forward"
                  aria-label={"Move layer " + (i + 1) + " forward"}
                  disabled={i === layers.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  className={action}
                  title="Duplicate layer"
                  aria-label={"Duplicate layer " + (i + 1)}
                  disabled={full || layer.renderer === "artwork"}
                  onClick={() => insert({ ...layer, id: itemId() }, i + 1)}
                >
                  <Copy size={14} />
                </button>
                <button
                  className={action}
                  title="Remove layer"
                  aria-label={"Remove layer " + (i + 1)}
                  disabled={last || layers.length === 1}
                  onClick={() =>
                    update(layers.filter((other) => other !== layer))
                  }
                >
                  <Trash2 size={14} />
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="space-y-1 rounded-lg bg-ink-950/60 p-3">
        {selected.renderer !== "artwork" && (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <Hue
              label="Layer colour"
              color={selected.color ?? cue.color}
              change={(color) => replace({ ...selected, color })}
            />
            {selected.color && (
              <button
                className="text-ember-300 hover:underline"
                onClick={() => replace({ ...selected, color: undefined })}
              >
                Use main
              </button>
            )}
          </div>
        )}
        {selected.renderer === "artwork" && (
          <CardSource cue={cue} change={change} sources={sources} />
        )}
        {selected.renderer === "particles" ? (
          <Particles
            layer={selected}
            change={(patch) => replace({ ...selected, ...patch })}
          />
        ) : (
          <Slider
            label="Opacity"
            value={selected.opacity}
            change={(opacity) => replace({ ...selected, opacity })}
          />
        )}
      </div>
    </section>
  );
}
