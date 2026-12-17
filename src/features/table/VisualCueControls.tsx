import {
  ChevronDown,
  CloudOff,
  LoaderCircle,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { SceneAlert } from "@/features/scenes/SceneAlert";
import { MenuItem, SceneMenu } from "@/features/scenes/SceneMenu";
import { VisualCueIcon } from "@/features/scenes/VisualCueIcon";
import {
  defaultWeatherStrength,
  effectSlot,
  isWeather,
  replacing,
} from "@/features/scenes/visual-presets";
import { useVisualDelivery } from "./use-visual-delivery";
import { VisualCueGroups } from "./VisualCueGroups";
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
      // All the weather layers in one Play all share a request ID, while
      // their timers, individual stop buttons and paint receipts differ.
      const key = JSON.stringify([scope, cue.requestId, cue.id]);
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
    "aria-description":
      cue.remainingMs == null
        ? undefined
        : seconds(cue.remainingMs) + " remaining",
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

// Collapsed lists and cues without a definition still need a stop.
function ActiveCue({
  row,
  definition,
  delivery,
}: {
  row: ActiveRow;
  definition?: Cues[number];
  delivery: Delivery;
}) {
  const { cue, group, channel } = row;
  const name =
    definition?.name ?? (channel === "visual" ? "Visual" : "Weather");
  return (
    <button
      type="button"
      {...stopControl(row, delivery, name)}
      className={
        "flex h-9 w-full min-w-0 shrink-0 items-center gap-1.5 rounded-md border border-ink-600 bg-ink-850 px-2 text-left text-xs hover:bg-ink-800 disabled:opacity-50" +
        (channel === "weather" ? " only:mt-auto" : "")
      }
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ink-100" title={name}>
          {name}
        </span>
        <span className="block truncate text-ink-300 tabular-nums">
          TV {group.map((s) => s.target).join(", ")}
        </span>
      </span>
      <span className="text-ember-300 tabular-nums">
        {cue.remainingMs == null ? "Off" : seconds(cue.remainingMs)}
      </span>
      <Square
        size={12}
        className="shrink-0 text-ember-300"
        fill="currentColor"
      />
    </button>
  );
}

// Keep the timer slot the same size even if one screen finishes early.
// Separate starts still need separate, explicitly targeted stop commands.
function CueStop({
  rows,
  delivery,
  name,
  audience,
}: {
  rows: ActiveRow[];
  delivery: Delivery;
  name: string;
  audience: number;
}) {
  const [row] = rows;
  if (!row) return null;
  const partial = row.group.length < audience;
  const style =
    "absolute inset-y-0 right-0 flex w-12 items-center justify-center rounded-[7px] text-xs text-ember-300 tabular-nums enabled:hover:bg-ember-500/15 disabled:opacity-50";
  if (rows.length > 1 || (partial && row.group.length > 2)) {
    return (
      <SceneMenu
        label={"Stop " + name + " by screen"}
        className={style + " gap-1"}
        trigger={
          <>
            <Square size={12} fill="currentColor" />
            <ChevronDown size={12} />
          </>
        }
      >
        {rows.map((entry) => (
          <MenuItem key={entry.key} {...stopControl(entry, delivery, name)}>
            <Square size={12} />
            {destination(entry.group)}
            <span className="ml-auto tabular-nums">
              {entry.cue.remainingMs == null
                ? "Off"
                : seconds(entry.cue.remainingMs)}
            </span>
          </MenuItem>
        ))}
      </SceneMenu>
    );
  }
  return (
    <button
      type="button"
      {...stopControl(row, delivery, name)}
      className={style + " flex-col"}
    >
      <span className="flex w-full items-center justify-end gap-1 pr-2">
        <Square size={12} fill="currentColor" />
        {row.cue.remainingMs == null ? "Off" : seconds(row.cue.remainingMs)}
      </span>
      {partial && <span>TV {row.group.map((s) => s.target).join(", ")}</span>}
    </button>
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
  const layer =
    effectSlot(cue.kind) +
    (canKeep ? " · " + (cue.strength ?? defaultWeatherStrength) + "%" : "");
  const replacement = replacements.size
    ? "Replaces " + [...replacements].join(", ")
    : "";
  const detail = [layer, replacement, issue || keepIssue]
    .filter(Boolean)
    .join(" · ");

  // Older TVs can keep weather and play the same timed cue in the
  // foreground simultaneously. Their two stop commands are independent.
  const holds = rows.filter(
    (row) => row.channel === "weather" && row.cue.remainingMs == null,
  );
  const [hold] = holds;
  const held =
    hold &&
    (hold.group.length === selected.length ||
      (holds.length === 1 &&
        hold.group.length <= 2 &&
        rows.some((row) => row.channel === "visual")))
      ? hold
      : undefined;
  const stops = rows.filter((row) => row !== held);
  const keepTitle =
    issue ||
    keepIssue ||
    fallback ||
    (sound
      ? "Keep this weather on and play its linked sound once"
      : "Keep this weather on until stopped");

  return (
    <div className="flex min-w-0 gap-1">
      {/* The timer and its stop action share the same space, even while
          another screen is still painting. Never squeeze the cue name. */}
      <div
        className={
          "relative flex min-h-11 min-w-0 flex-1 rounded-lg border bg-ink-850 " +
          (stops.length ? "border-ember-400" : "border-ink-600")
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
          aria-description={detail}
          title={[cue.text || cue.name, detail, fallback]
            .filter(Boolean)
            .join("\n")}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-[7px] py-1.5 pr-12 pl-2.5 text-left enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <VisualCueIcon cue={cue} />
          <span className="min-w-0 flex-1">
            <span className="block break-words">{cue.name}</span>
            <span
              aria-hidden
              className={
                "block truncate text-xs tabular-nums " +
                (issue || keepIssue ? "text-amber-200" : "text-ink-300")
              }
            >
              {issue || keepIssue || replacement || layer}
            </span>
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
          {!stops.length && (
            <span
              aria-hidden
              className="absolute right-2 text-xs text-ink-300 tabular-nums"
            >
              {cue.durationMs / 1000}s
            </span>
          )}
        </button>
        <CueStop
          rows={stops}
          delivery={delivery}
          name={cue.name}
          audience={selected.length}
        />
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
                title: [keepTitle, replacement].filter(Boolean).join("\n"),
                "aria-description": detail,
              })}
          aria-pressed={!!held}
          className="min-h-11 w-16 shrink-0 rounded-lg border border-ink-600 bg-ink-850 px-1 text-xs font-medium text-ink-100 enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400 aria-pressed:border-ember-400 aria-pressed:text-ember-300"
        >
          {held ? "Off" : "Keep on"}
          {held && held.group.length < selected.length && (
            <span className="block">
              TV {held.group.map((s) => s.target).join(", ")}
            </span>
          )}
        </button>
      )}
    </div>
  );
}

// Show actionable failures beside the other dialog alerts. A failed
// renderer can report the same request on every poll until the next try.
function VisualWarnings({
  alerts,
  delivery,
  warning,
  selected = [],
  cues = [],
}: {
  alerts: HTMLDivElement | null;
  delivery: Delivery;
  warning?: string;
  selected?: ScreenSummary[];
  cues?: Cues;
}) {
  const messages = new Map<string, string>();
  for (const screen of selected) {
    const failure = screen.weatherFailure;
    if (!failure) continue;
    const name =
      cues.find((cue) => cue.id === failure.id)?.name ?? "the atmosphere";
    messages.set(
      screen.target + ":" + failure.requestId,
      `Screen ${screen.target} couldn’t display ${name}. Check the display before trying again.`,
    );
  }
  for (const message of [
    warning,
    delivery.visual.warning,
    delivery.weather.warning,
    delivery.group.warning,
  ]) {
    if (message) messages.set(message, message);
  }
  // Receipts expire independently. Removing one must not reopen a
  // dismissed failure, but a fresh request must be able to warn again.
  const [dismissed, dismiss] = useState<string[]>([]);
  const current = dismissed.filter((id) => messages.has(id));
  if (current.length !== dismissed.length) dismiss(current);
  const visible = [...messages].filter(([id]) => !dismissed.includes(id));
  if (!alerts || !visible.length) return null;
  return createPortal(
    <SceneAlert
      inline
      tone="warning"
      dismissLabel="Dismiss visual warning"
      message={visible.map(([id, message]) => (
        <span key={id} className="block">
          {message}
        </span>
      ))}
      dismiss={() => dismiss([...messages.keys()])}
    />,
    alerts,
  );
}

export function VisualCueControls({
  alerts,
  live,
  switching,
}: {
  alerts: HTMLDivElement | null;
  live: SceneTarget;
  switching: boolean;
}) {
  const delivery = useVisualDelivery(live);
  const picture = live.target?.picture ?? [];
  const definitions = picture.find((s) => s.visualCues?.length);
  const cues = definitions?.visualCues ?? [];
  if (
    !cues.length &&
    !picture.some((s) => s.visualCue || activeWeather(s).length)
  ) {
    return <VisualWarnings alerts={alerts} delivery={delivery} />;
  }
  return (
    <VisualPanel
      key={live.target?.key}
      alerts={alerts}
      picture={picture}
      cues={cues}
      groups={definitions?.visualCueGroups}
      delivery={delivery}
      blocked={live.playback.blocked || switching}
    />
  );
}

function VisualPanel({
  alerts,
  picture,
  cues,
  groups,
  delivery,
  blocked,
}: {
  alerts: HTMLDivElement | null;
  picture: ScreenSummary[];
  cues: Cues;
  groups?: ScreenSummary["visualCueGroups"];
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
  const separate = rows.map((row) => {
    const definition = cues.find((cue) => cue.id === row.cue.id);
    if (expanded && definition) return null;
    return (
      <ActiveCue
        key={row.key}
        row={row}
        definition={definition}
        delivery={delivery}
      />
    );
  });
  const disabled = blocked || !!warning || !!waiting || !selected.length;
  const { visual, weather, group } = delivery;
  const pending = [
    ...new Set(
      [
        waiting,
        ...rows.map((row) => row.pending),
        visual.checking && !active.length && visual.message,
        weather.checking && !layers.length && weather.message,
        group.checking && group.message,
      ].filter(Boolean),
    ),
  ].join(" · ");
  const weatherCount = cues.filter((cue) => isWeather(cue.kind)).length;
  const multipleWeather =
    layeredWeather(selected) &&
    (weatherCount > 1 ||
      (weatherCount > 0 && picture.length > 1) ||
      layers.length > 1);
  const stopAll = "Stop all weather on " + destination(selected);
  return (
    <section aria-label="Visual cues" className="flex min-w-0 flex-col gap-2">
      <VisualWarnings
        alerts={alerts}
        delivery={delivery}
        selected={selected}
        cues={cues}
        warning={warning}
      />
      {/* When folded, the destination and stops share two rows. Expiry or
          a second GM triggering a cue must not move Sounds and Screens. */}
      <div
        className={
          expanded
            ? "flex items-center gap-2"
            : "grid h-19 grid-cols-[8rem_minmax(0,1fr)] grid-rows-2 items-center gap-x-2 gap-y-1"
        }
      >
        <div className={expanded ? "contents" : "flex items-center"}>
          <button
            type="button"
            aria-expanded={expanded}
            aria-busy={!!pending}
            title={warning || pending || undefined}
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
        </div>
        {picture.length > 1 ? (
          <select
            aria-label="Visual destination"
            className={
              "min-w-0 rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-xs text-ink-100" +
              (expanded ? " max-w-[60%]" : " col-start-1")
            }
            value={target}
            onChange={(e) => {
              setTarget(Number(e.target.value));
              visual.dismiss();
              weather.dismiss();
              group.dismiss();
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
          <span className="col-start-1 text-xs text-ink-300">
            {destination(picture)}
          </span>
        )}
        {!expanded && (
          <div className="col-start-2 row-span-2 row-start-1 flex h-full min-w-0 flex-col gap-1 overflow-y-auto">
            {separate}
          </div>
        )}
      </div>
      {expanded && separate}
      {/* Folding the panel must preserve group expansion and Play all settings. */}
      <div className={expanded ? "flex min-w-0 flex-col gap-1.5" : "hidden"}>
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
                group.dismiss();
              }}
            />
            Include linked sounds
          </label>
        )}
        <VisualCueGroups
          groups={groups}
          cues={cues}
          selected={selected}
          delivery={group}
          blocked={disabled}
          withSound={withSound}
          renderCue={(cue) => (
            <CueRow
              key={cue.id}
              cue={cue}
              rows={rows.filter((row) => row.cue.id === cue.id)}
              selected={selected}
              delivery={delivery}
              blocked={disabled}
              withSound={withSound}
            />
          )}
        />
      </div>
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
        {!group.checking && !group.warning && group.message && (
          <p>{group.message}</p>
        )}
      </div>
    </section>
  );
}
