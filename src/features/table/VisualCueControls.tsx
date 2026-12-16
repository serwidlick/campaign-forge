import { Sparkles, Square, Volume2 } from "lucide-react";
import { useState } from "react";
import { visualCueIcons } from "@/features/scenes/visual-cue-icons";
import {
  defaultWeatherStrength,
  isWeather,
  weatherLabels,
} from "@/features/scenes/visual-cues";
import { useVisualDelivery } from "./use-visual-delivery";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import {
  activeWeather,
  layeredWeather,
  visualBlock,
  visualIssue,
  visualSound,
  type VisualChannel,
} from "./screen-visuals";
import type { SceneTarget } from "./use-scene-target";

const destination = (screens: ScreenSummary[]) =>
  screenNames(screens.map((s) => s.target));

type ActiveGroup = {
  cue: NonNullable<ScreenSummary["weatherCue"]>;
  group: ScreenSummary[];
  waiting: ScreenSummary[];
};

// Independent starts of the same cue get separate controls. A change on
// one TV never redirects a stop to another TV playing that cue.
function activeRows(picture: ScreenSummary[], channel: VisualChannel) {
  const groups = new Map<string, ActiveGroup>();
  for (const screen of picture) {
    const entries =
      channel === "weather"
        ? activeWeather(screen)
        : screen.visualCue
          ? [screen.visualCue]
          : [];
    for (const cue of entries) {
      let row = groups.get(cue.requestId);
      if (!row) {
        row = { cue, group: [], waiting: [] };
        groups.set(cue.requestId, row);
      }
      row.group.push(screen);
      if (!cue.painted) row.waiting.push(screen);
    }
  }
  return Array.from(groups.values(), ({ cue, group, waiting }) => {
    let status =
      cue.remainingMs != null
        ? Math.ceil(cue.remainingMs / 1000) + "s"
        : "Kept on";
    if (waiting.length)
      status =
        waiting.length === group.length
          ? "Sending…"
          : "Waiting for " + destination(waiting);
    return {
      cue,
      group,
      channel,
      status,
      partial: waiting.length > 0 && waiting.length < group.length,
    };
  });
}

type Delivery = ReturnType<typeof useVisualDelivery>;
type Cues = NonNullable<ScreenSummary["visualCues"]>;

function ActiveCue({
  row,
  definition,
  delivery,
  compact,
}: {
  row: ReturnType<typeof activeRows>[number];
  definition?: Cues[number];
  delivery: Delivery;
  compact: boolean;
}) {
  const { cue, group, channel, status } = row;
  const foreground = channel === "visual";
  const layer = !foreground && layeredWeather(group);
  const name = definition?.name ?? (foreground ? "Visual" : "Weather");
  const clear = foreground ? "Clear visual" : layer ? "Stop" : "Stop weather";
  const label = destination(group);
  const action = (layer ? "Stop " + name : clear) + " on " + label;
  const Icon = definition && visualCueIcons[definition.kind];
  return (
    <div
      className={
        "flex min-h-11 min-w-0 items-center gap-1.5 " +
        (compact ? "" : "col-span-full")
      }
    >
      {layer && Icon && (
        <Icon
          size={16}
          aria-hidden
          color={definition.color}
          className="shrink-0"
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-ink-100" title={name}>
          {name}
        </p>
        <p className="text-ink-300 tabular-nums">
          {compact ? status : label + " · " + status}
        </p>
      </div>
      <button
        type="button"
        className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-md border border-ink-600 px-2 py-2 text-ink-100 hover:bg-ink-800 disabled:opacity-50"
        aria-label={action}
        title={action}
        disabled={delivery[channel].busy}
        onClick={() =>
          void delivery[channel].send(
            group,
            layer ? { stopCueId: cue.id } : undefined,
          )
        }
      >
        <Square size={12} /> {!compact && clear}
      </button>
    </div>
  );
}

export function VisualCueControls({
  live,
  switching,
}: {
  live: SceneTarget;
  switching: boolean;
}) {
  const delivery = useVisualDelivery(live);
  const picture = live.target?.picture ?? [];
  const cues = picture.find((s) => s.visualCues?.length)?.visualCues ?? [];
  if (
    !cues.length &&
    !picture.some((s) => s.visualCue || activeWeather(s).length)
  ) {
    const warning = delivery.visual.warning || delivery.weather.warning;
    return warning ? (
      <p role="status" className="text-xs text-amber-200">
        {warning}
      </p>
    ) : null;
  }
  return (
    <VisualPanel
      key={live.target?.key}
      picture={picture}
      cues={cues}
      delivery={delivery}
      blocked={live.playback.blocked || switching}
    />
  );
}

function VisualPanel({
  picture,
  cues,
  delivery,
  blocked,
}: {
  picture: ScreenSummary[];
  cues: Cues;
  delivery: Delivery;
  blocked: boolean;
}) {
  const [target, setTarget] = useState(0);
  const [withSound, setWithSound] = useState(true);
  const [expanded, setExpanded] = useState(
    () => !window.matchMedia("(max-width: 767px)").matches,
  );
  const selected = target
    ? picture.filter((s) => s.target === target)
    : picture;
  const reason = visualBlock(selected);
  const active = activeRows(selected, "visual");
  const layers = activeRows(selected, "weather");
  const rows = [...active, ...layers];
  const hasWeather = cues.some(({ kind }) => isWeather(kind));
  const layered = layeredWeather(selected);
  const { visual, weather } = delivery;
  const info = [
    reason,
    !visual.warning && !active.length && visual.message,
    !weather.warning && !layers.length && weather.message,
  ].filter(Boolean);
  if (
    !info.length &&
    !active.length &&
    !layers.length &&
    !visual.warning &&
    !weather.warning
  )
    info.push(
      !hasWeather
        ? "One visual at a time per screen"
        : layered
          ? "Combine rain, fog and thunder. Keep on runs each effect silently until stopped."
          : "Keep on adds silent weather behind timed cues.",
    );
  return (
    <section aria-label="Visual cues" className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-h-8 items-center gap-1 text-sm font-semibold text-ink-100"
          onClick={() => setExpanded(!expanded)}
        >
          <span aria-hidden>{expanded ? "▾" : "▸"}</span> Visuals ·{" "}
          {cues.length}
        </button>
        {picture.length > 1 ? (
          <select
            aria-label="Visual destination"
            className="min-w-0 max-w-[60%] rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-xs text-ink-100"
            value={target}
            onChange={(e) => {
              setTarget(Number(e.target.value));
              visual.dismiss();
              weather.dismiss();
            }}
          >
            <option value={0}>{destination(picture)}</option>
            {picture.map((s) => (
              <option key={s.target} value={s.target}>
                Screen {s.target}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-xs text-ink-300">{destination(picture)}</span>
        )}
      </div>
      <div
        className={
          "flex flex-col gap-1 text-xs " +
          (hasWeather ? "min-h-23" : "min-h-11")
        }
      >
        {/* All three layers and a foreground visual fit above the triggers
            without moving them. Keep explicit destinations for split groups. */}
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 empty:hidden">
          {rows.map((row) => (
            <ActiveCue
              key={row.channel + row.cue.requestId}
              row={row}
              definition={cues.find((c) => c.id === row.cue.id)}
              delivery={delivery}
              compact={
                layered &&
                rows.length > 2 &&
                row.group.length === selected.length &&
                !row.partial
              }
            />
          ))}
        </div>
        <div role="status" className="empty:hidden">
          {visual.warning && <p className="text-amber-200">{visual.warning}</p>}
          {weather.warning && (
            <p className="text-amber-200">{weather.warning}</p>
          )}
          {info.map((message, i) => (
            <p key={i}>{message}</p>
          ))}
        </div>
      </div>
      {expanded && (
        <fieldset
          disabled={blocked || !!reason || !selected.length}
          className="flex min-w-0 flex-col gap-1.5 disabled:opacity-50"
        >
          {cues.some((c) => c.trackId) && (
            <label className="flex min-h-8 items-center gap-2 text-xs text-ink-200">
              <input
                type="checkbox"
                className="accent-ember-400"
                checked={withSound}
                disabled={visual.busy || weather.busy}
                onChange={(e) => {
                  setWithSound(e.target.checked);
                  visual.dismiss();
                  weather.dismiss();
                }}
              />
              Include linked sounds
            </label>
          )}
          {cues.map((cue) => {
            const Icon = visualCueIcons[cue.kind] ?? Sparkles;
            const kind = cue.kind;
            const canKeep = isWeather(kind);
            const timedLayer = canKeep && layered;
            const channel = timedLayer ? weather : visual;
            const issue = visualIssue(
              selected,
              cue.id,
              timedLayer ? "weather" : "visual",
            );
            const fallback =
              !issue && withSound && visualSound(selected, cue.id);
            const sound = !issue && !!cue.trackId && withSound && !fallback;
            const current = (timedLayer ? layers : active).some(
              ({ cue: activeCue }) =>
                activeCue.id === cue.id && activeCue.remainingMs != null,
            );
            const keepIssue =
              canKeep &&
              !timedLayer &&
              visualIssue(selected, cue.id, "weather");
            const kept =
              canKeep &&
              selected.every((s) =>
                activeWeather(s).some(
                  (entry) => entry.id === cue.id && entry.remainingMs == null,
                ),
              );
            const detail =
              canKeep &&
              weatherLabels[kind] +
                " · " +
                (cue.strength ?? defaultWeatherStrength) +
                "%";
            return (
              <div key={cue.id} className="flex min-w-0 flex-wrap gap-1">
                <button
                  type="button"
                  disabled={!!issue || channel.busy}
                  onClick={() =>
                    void channel.send(selected, {
                      cueId: cue.id,
                      visualOnly: !!cue.trackId && !sound,
                      ...(timedLayer && { weatherTimed: true }),
                    })
                  }
                  aria-description={detail || undefined}
                  title={issue || fallback || cue.text || cue.name}
                  className={
                    "flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg border bg-ink-850 px-2.5 py-1.5 text-left enabled:hover:bg-ink-800 disabled:cursor-not-allowed " +
                    (current ? "border-ember-400" : "border-ink-600")
                  }
                >
                  <Icon
                    aria-hidden
                    size={16}
                    className="shrink-0"
                    color={cue.color}
                  />
                  <span className="min-w-0 grow">
                    <span className="block break-words">{cue.name}</span>
                    {detail && (
                      <span
                        aria-hidden
                        className="block text-xs text-ink-300 tabular-nums"
                      >
                        {detail}
                      </span>
                    )}
                    {issue && (
                      <span className="block text-xs text-amber-200">
                        {issue}
                      </span>
                    )}
                    {fallback && (
                      <span className="block text-xs text-amber-200">
                        Play visual only · {fallback}
                      </span>
                    )}
                  </span>
                  {sound && (
                    <Volume2
                      aria-label="With sound"
                      size={14}
                      className="shrink-0 text-ink-300"
                    />
                  )}
                  <span
                    aria-hidden
                    className="text-xs text-ink-300 tabular-nums"
                  >
                    {cue.durationMs / 1000}s
                  </span>
                </button>
                {canKeep && (
                  <button
                    type="button"
                    disabled={!!issue || !!keepIssue || kept || weather.busy}
                    onClick={() =>
                      void weather.send(selected, { cueId: cue.id })
                    }
                    aria-label={"Keep " + cue.name + " on"}
                    aria-pressed={kept}
                    title={
                      issue ||
                      keepIssue ||
                      "Keep this weather on without sound until stopped"
                    }
                    className="min-h-11 w-16 shrink-0 rounded-lg border border-ink-600 bg-ink-850 px-1 text-xs font-medium text-ink-100 enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400 aria-pressed:border-ember-400 aria-pressed:text-ember-300"
                  >
                    {kept ? "On" : "Keep on"}
                  </button>
                )}
                {keepIssue && !issue && (
                  <p className="w-full text-xs text-amber-200">{keepIssue}</p>
                )}
              </div>
            );
          })}
        </fieldset>
      )}
      {layered && layers.length > 1 && (
        <button
          type="button"
          className="self-end rounded-md px-2 py-1.5 text-xs text-ink-200 hover:bg-ink-800 disabled:opacity-50"
          aria-label={"Stop all weather on " + destination(selected)}
          disabled={weather.busy}
          onClick={() => void weather.send(selected)}
        >
          Stop all weather
        </button>
      )}
    </section>
  );
}
