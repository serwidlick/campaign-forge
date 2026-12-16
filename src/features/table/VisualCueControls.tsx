import { CloudOff, LoaderCircle, Square, Volume2, VolumeX } from "lucide-react";
import { useState } from "react";
import { VisualCueIcon } from "@/features/scenes/VisualCueIcon";
import {
  defaultWeatherStrength,
  effectSlot,
  isWeather,
  replacing,
} from "@/features/scenes/visual-presets";
import { useVisualDelivery } from "./use-visual-delivery";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import {
  activeWeather,
  layeredWeather,
  visualAvailability,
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
      // A legacy weather stop clears a whole slot. Never issue that stop
      // to a layered TV that may also be showing other effects.
      const scope =
        channel === "weather" && screen.weatherCues != null ? "layer" : channel;
      const key = scope + ":" + cue.requestId;
      let row = groups.get(key);
      if (!row) {
        row = { cue, group: [], waiting: [] };
        groups.set(key, row);
      }
      row.group.push(screen);
      if (!cue.painted) row.waiting.push(screen);
    }
  }
  return Array.from(groups, ([key, { cue, group, waiting }]) => ({
    key,
    cue,
    group,
    channel,
    pending: !waiting.length
      ? undefined
      : waiting.length === group.length
        ? "Sending…"
        : "Waiting for " + destination(waiting),
  }));
}

type Delivery = ReturnType<typeof useVisualDelivery>;
type Cues = NonNullable<ScreenSummary["visualCues"]>;
type ActiveRow = ReturnType<typeof activeRows>[number];

function stopControl(row: ActiveRow, delivery: Delivery, name: string) {
  const { cue, group, channel } = row;
  const layer = channel === "weather" && layeredWeather(group);
  const action =
    channel === "visual"
      ? "Clear visual"
      : cue.remainingMs == null
        ? "Turn off " + name
        : "Stop " + name;
  const label = action + " on " + destination(group);
  return {
    disabled: delivery[channel].busy,
    "aria-label": label,
    title: label,
    onClick: () =>
      void delivery[channel].send(
        group,
        layer ? { stopCueId: cue.id } : undefined,
      ),
  };
}

function seconds(ms: number) {
  return Math.ceil(ms / 1000) + "s";
}

// Keep a separate stop only for a split audience, a collapsed panel or a
// missing definition. Split rows sit below their cue and omit its name.
function ActiveCue({
  row,
  definition,
  delivery,
  split = false,
}: {
  row: ActiveRow;
  definition?: Cues[number];
  delivery: Delivery;
  split?: boolean;
}) {
  const { cue, group, channel } = row;
  const name =
    definition?.name ?? (channel === "visual" ? "Visual" : "Weather");
  return (
    <div className="flex min-h-10 w-full min-w-0 items-center gap-2 text-xs">
      {!split && definition && <VisualCueIcon cue={definition} />}
      <div className="min-w-0 flex-1">
        {!split && (
          <p className="truncate text-ink-100" title={name}>
            {name}
          </p>
        )}
        <p className="text-ink-300 tabular-nums">
          {destination(group)}
          {cue.remainingMs != null && " · " + seconds(cue.remainingMs)}
        </p>
      </div>
      <button
        type="button"
        {...stopControl(row, delivery, name)}
        className="inline-flex min-h-9 w-16 shrink-0 items-center justify-center gap-1 rounded-md border border-ink-600 text-ink-100 hover:bg-ink-800 disabled:opacity-50"
      >
        <Square size={12} />{" "}
        {channel === "visual"
          ? "Clear"
          : cue.remainingMs == null
            ? "Off"
            : "Stop"}
      </button>
    </div>
  );
}

function CueRow({
  cue,
  selected,
  rows,
  delivery,
  blocked,
  withSound,
}: {
  cue: Cues[number];
  selected: ScreenSummary[];
  rows: ActiveRow[];
  delivery: Delivery;
  blocked: boolean;
  withSound: boolean;
}) {
  const canKeep = isWeather(cue.kind);
  const timedLayer = canKeep && layeredWeather(selected);
  const { weather, visual } = delivery;
  const channel = timedLayer ? weather : visual;
  const issue = visualIssue(
    selected,
    cue.id,
    timedLayer ? "weather" : "visual",
  );
  const keepIssue =
    canKeep && !timedLayer && visualIssue(selected, cue.id, "weather");
  const fallback = !issue && withSound && visualSound(selected, cue.id);
  const sound = !issue && !!cue.trackId && withSound && !fallback;
  const trigger = { cueId: cue.id, visualOnly: !!cue.trackId && !sound };
  const replacements = new Set(
    selected
      .map((screen) => {
        const active = canKeep
          ? activeWeather(screen)
          : screen.visualCue
            ? [screen.visualCue]
            : [];
        return replacing(
          cue,
          screen.visualCues?.filter((c) => active.some((a) => a.id === c.id)) ??
            [],
        );
      })
      .filter(Boolean),
  );
  const detail =
    effectSlot(cue.kind) +
    (canKeep ? " · " + (cue.strength ?? defaultWeatherStrength) + "%" : "") +
    (replacements.size ? " · Replaces " + [...replacements].join(", ") : "");

  // Older TVs can keep weather and play the same timed cue in the
  // foreground simultaneously. Their two stop commands are independent.
  const shared = rows.filter((row) => row.group.length === selected.length);
  const held = shared.find(
    (row) => row.channel === "weather" && row.cue.remainingMs == null,
  );
  const timed = shared.find((row) => row.cue.remainingMs != null);
  const keepTitle =
    issue ||
    keepIssue ||
    fallback ||
    (sound
      ? "Keep this weather on and play its linked sound once"
      : "Keep this weather on until stopped");

  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {/* The timer and its stop action share the same space, even while
          another screen is still painting. Never squeeze the cue name. */}
      <div
        className={
          "relative flex min-h-11 min-w-0 flex-1 rounded-lg border bg-ink-850 " +
          (timed ? "border-ember-400" : "border-ink-600")
        }
      >
        <button
          type="button"
          disabled={blocked || !!issue || channel.busy}
          onClick={() =>
            void channel.send(selected, {
              ...trigger,
              ...(timedLayer && { weatherTimed: true }),
            })
          }
          aria-description={detail || undefined}
          title={issue || fallback || cue.text || cue.name}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[7px] py-1.5 pr-12 pl-2.5 text-left enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <VisualCueIcon cue={cue} />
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
              <span className="block text-xs text-amber-200">{issue}</span>
            )}
          </span>
          {cue.trackId && (
            <span className="w-3.5 shrink-0">
              {sound ? (
                <Volume2
                  aria-label="With sound"
                  size={14}
                  className="text-ink-300"
                />
              ) : fallback ? (
                <>
                  <VolumeX size={14} className="text-amber-200" />
                  <span className="sr-only">Play visual only · {fallback}</span>
                </>
              ) : null}
            </span>
          )}
          {!timed && (
            <span
              aria-hidden
              className="absolute right-2.5 text-xs text-ink-300 tabular-nums"
            >
              {cue.durationMs / 1000}s
            </span>
          )}
        </button>
        {timed?.cue.remainingMs != null && (
          <button
            type="button"
            {...stopControl(timed, delivery, cue.name)}
            className="absolute inset-y-0 right-0 flex w-12 items-center justify-end gap-1 rounded-[7px] pr-2.5 text-xs text-ember-300 tabular-nums enabled:hover:bg-ember-500/15 disabled:opacity-50"
          >
            <Square size={12} fill="currentColor" />{" "}
            {seconds(timed.cue.remainingMs)}
          </button>
        )}
      </div>
      {canKeep && (
        <button
          key="hold"
          type="button"
          {...(held
            ? stopControl(held, delivery, cue.name)
            : {
                disabled: blocked || !!issue || !!keepIssue || weather.busy,
                onClick: () => void weather.send(selected, trigger),
                "aria-label": "Keep " + cue.name + " on",
                title: keepTitle,
              })}
          aria-pressed={!!held}
          className="min-h-11 w-16 shrink-0 rounded-lg border border-ink-600 bg-ink-850 px-1 text-xs font-medium text-ink-100 enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400 aria-pressed:border-ember-400 aria-pressed:text-ember-300"
        >
          {held ? "Off" : "Keep on"}
        </button>
      )}
      {keepIssue && !issue && !held && (
        <p className="w-full text-xs text-amber-200">{keepIssue}</p>
      )}
      {rows.map(
        (row) =>
          row !== held &&
          row !== timed && (
            <ActiveCue
              key={row.key}
              row={row}
              definition={cue}
              delivery={delivery}
              split
            />
          ),
      )}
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
  const { warning, waiting } = visualAvailability(selected);
  const active = activeRows(selected, "visual");
  const layers = activeRows(selected, "weather");
  const rows = [...active, ...layers];
  const visible = expanded ? cues : [];
  const disabled = blocked || !!warning || !!waiting || !selected.length;
  const { visual, weather } = delivery;
  const pending = [
    ...new Set(
      [
        waiting,
        ...rows.map((row) => row.pending),
        visual.checking && !active.length && visual.message,
        weather.checking && !layers.length && weather.message,
      ].filter(Boolean),
    ),
  ].join(" · ");
  const multipleWeather =
    layeredWeather(selected) &&
    (cues.filter((cue) => isWeather(cue.kind)).length > 1 || layers.length > 1);
  const stopAll = "Stop all weather on " + destination(selected);
  return (
    <section aria-label="Visual cues" className="flex min-w-0 flex-col gap-2">
      {selected.map(
        (s) =>
          s.weatherFailure && (
            <p key={s.target} role="status" className="text-xs text-amber-200">
              Screen {s.target} couldn’t display{" "}
              {cues.find((c) => c.id === s.weatherFailure?.id)?.name ??
                "the atmosphere"}
              . Check the display before trying again.
            </p>
          ),
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-busy={!!pending}
          title={pending || undefined}
          className="mr-auto flex min-h-8 shrink-0 items-center gap-1 text-sm font-semibold text-ink-100"
          onClick={() => setExpanded(!expanded)}
        >
          <span aria-hidden className="grid size-3.5 place-items-center">
            {pending ? (
              <LoaderCircle
                size={14}
                className="text-ember-300 motion-safe:animate-spin"
              />
            ) : expanded ? (
              "▾"
            ) : (
              "▸"
            )}
          </span>{" "}
          Visuals · {cues.length}
        </button>
        {multipleWeather && (
          <button
            type="button"
            className="grid size-8 shrink-0 place-items-center rounded-md text-ink-200 enabled:hover:bg-ink-800 disabled:opacity-40"
            aria-label={stopAll}
            title={stopAll}
            disabled={weather.busy || layers.length < 2}
            onClick={() => void weather.send(selected)}
          >
            <CloudOff size={16} />
          </button>
        )}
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
      {rows.map(
        (row) =>
          !visible.some((cue) => cue.id === row.cue.id) && (
            <ActiveCue
              key={row.key}
              row={row}
              definition={cues.find((c) => c.id === row.cue.id)}
              delivery={delivery}
            />
          ),
      )}
      {expanded && (
        <div className="flex min-w-0 flex-col gap-1.5">
          {cues.some((c) => c.trackId) && (
            <label className="flex min-h-8 items-center gap-2 text-xs text-ink-200">
              <input
                type="checkbox"
                className="accent-ember-400"
                checked={withSound}
                disabled={disabled || visual.busy || weather.busy}
                onChange={(e) => {
                  setWithSound(e.target.checked);
                  visual.dismiss();
                  weather.dismiss();
                }}
              />
              Include linked sounds
            </label>
          )}
          {cues.map((cue) => (
            <CueRow
              key={cue.id}
              cue={cue}
              rows={rows.filter((row) => row.cue.id === cue.id)}
              selected={selected}
              delivery={delivery}
              blocked={disabled}
              withSound={withSound}
            />
          ))}
        </div>
      )}
      <div role="status" className="sr-only">
        {pending && <p>{pending}</p>}
        {!visual.checking &&
          !visual.warning &&
          !active.length &&
          visual.message && <p>{visual.message}</p>}
        {!weather.checking &&
          !weather.warning &&
          !layers.length &&
          weather.message && <p>{weather.message}</p>}
      </div>
      <div role="status" className="text-xs empty:hidden">
        {warning && <p className="text-amber-200">{warning}</p>}
        {visual.warning && <p className="text-amber-200">{visual.warning}</p>}
        {weather.warning && <p className="text-amber-200">{weather.warning}</p>}
      </div>
    </section>
  );
}
