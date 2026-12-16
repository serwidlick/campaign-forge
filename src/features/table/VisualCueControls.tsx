import { Sparkles, Square, Volume2 } from "lucide-react";
import { useState } from "react";
import { visualCueIcons } from "@/features/scenes/visual-cue-icons";
import { useVisualDelivery } from "./use-visual-delivery";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { visualBlock, visualIssue, visualSound } from "./screen-visuals";
import type { SceneTarget } from "./use-scene-target";

const destination = (screens: ScreenSummary[]) =>
  screenNames(screens.map((s) => s.target));

function activeRows(
  picture: ScreenSummary[],
  field: "visualCue" | "weatherCue",
) {
  const groups = new Map<string, ScreenSummary[]>();
  for (const screen of picture) {
    const request = screen[field]?.requestId;
    if (!request) continue;
    const group = groups.get(request);
    if (group) group.push(screen);
    else groups.set(request, [screen]);
  }
  return Array.from(groups.values(), (group) => {
    const timed = field === "visualCue";
    const cue = group[0]![field]!;
    const waiting = group.filter((s) => !s[field]?.painted);
    let status = timed
      ? Math.ceil(group[0]!.visualCue!.remainingMs / 1000) + "s"
      : "Kept on";
    if (waiting.length)
      status =
        waiting.length === group.length
          ? "Sending…"
          : "Waiting for " + destination(waiting);
    return { cue, group, timed, status };
  });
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
  if (!cues.length && !picture.some((s) => s.visualCue || s.weatherCue)) {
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
  cues: NonNullable<ScreenSummary["visualCues"]>;
  delivery: ReturnType<typeof useVisualDelivery>;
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
  const active = activeRows(selected, "visualCue");
  const sustained = activeRows(selected, "weatherCue");
  const hasWeather = cues.some(
    ({ kind }) => kind === "rain" || kind === "mist",
  );
  const { visual, weather } = delivery;
  const info = [
    reason,
    !visual.warning && !active.length && visual.message,
    !weather.warning && !sustained.length && weather.message,
  ].filter(Boolean);
  if (
    !info.length &&
    !active.length &&
    !sustained.length &&
    !visual.warning &&
    !weather.warning
  )
    info.push(
      hasWeather
        ? "Keep on adds silent weather behind timed cues."
        : "One visual at a time per screen",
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
        {[...active, ...sustained].map(({ cue, group, timed, status }) => {
          const channel = timed ? visual : weather;
          const clear = timed ? "Clear visual" : "Stop weather";
          const name =
            cues.find((c) => c.id === cue.id)?.name ??
            (timed ? "Visual" : "Weather");
          const label = destination(group);
          return (
            <div
              key={clear + cue.requestId}
              className="flex min-h-11 min-w-0 items-center justify-between gap-1.5"
            >
              <div className="min-w-0">
                <p className="truncate text-ink-100" title={name}>
                  {name}
                </p>
                <p className="text-ink-300 tabular-nums">
                  {label} · {status}
                </p>
              </div>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-ink-600 px-2 py-2 text-ink-100 hover:bg-ink-800 disabled:opacity-50"
                aria-label={clear + " on " + label}
                disabled={channel.busy}
                onClick={() => void channel.send(group)}
              >
                <Square size={12} /> {clear}
              </button>
            </div>
          );
        })}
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
                disabled={visual.busy}
                onChange={(e) => {
                  setWithSound(e.target.checked);
                  visual.dismiss();
                }}
              />
              Include linked sounds
            </label>
          )}
          {cues.map((cue) => {
            const Icon = visualCueIcons[cue.kind] ?? Sparkles;
            const issue = visualIssue(selected, cue.id);
            const fallback =
              !issue && withSound && visualSound(selected, cue.id);
            const sound = !issue && !!cue.trackId && withSound && !fallback;
            const current = selected.some((s) => s.visualCue?.id === cue.id);
            const canKeep = cue.kind === "rain" || cue.kind === "mist";
            const keepIssue =
              canKeep && visualIssue(selected, cue.id, "weather");
            const kept = selected.every((s) => s.weatherCue?.id === cue.id);
            return (
              <div key={cue.id} className="flex min-w-0 flex-wrap gap-1">
                <button
                  type="button"
                  disabled={!!issue || visual.busy}
                  onClick={() =>
                    void visual.send(selected, cue.id, !!cue.trackId && !sound)
                  }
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
                    disabled={!!keepIssue || kept || weather.busy}
                    onClick={() => void weather.send(selected, cue.id)}
                    aria-label={"Keep " + cue.name + " on"}
                    aria-pressed={kept}
                    title={
                      keepIssue ||
                      "Keep this weather on without sound until stopped"
                    }
                    className="min-h-11 shrink-0 rounded-lg border border-ink-600 bg-ink-850 px-2 text-xs font-medium text-ink-100 enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-400 aria-pressed:border-ember-400 aria-pressed:text-ember-300"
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
    </section>
  );
}
