import { Bell, CircleDot, Square, Type, Volume2 } from "lucide-react";
import { useState } from "react";
import { useVisualDelivery } from "./use-visual-delivery";
import type { ScreenSummary } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { visualBlock, visualSound } from "./screen-visuals";
import type { SceneTarget } from "./use-scene-target";

const icons = { title: Type, focus: CircleDot, edge: Bell };
const destination = (screens: ScreenSummary[]) =>
  screenNames(screens.map((s) => s.target));

function activeRows(picture: ScreenSummary[]) {
  const first = picture[0]?.visualCue;
  if (first && picture.every((s) => s.visualCue?.requestId === first.requestId))
    return [picture];
  return picture.filter((s) => s.visualCue).map((s) => [s]);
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
  if (!cues.length && !picture.some((s) => s.visualCue)) {
    return delivery.warning ? (
      <p role="status" className="text-xs text-amber-200">
        {delivery.warning}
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
  const active = activeRows(selected);
  const { busy, send, warning, message, dismiss } = delivery;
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
              dismiss();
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
      <div className="flex min-h-11 flex-col gap-1 text-xs">
        {active.map((group) => {
          const cue = group[0]!.visualCue!;
          const name = cues.find((c) => c.id === cue.id)?.name ?? "Visual";
          const waiting = group.filter((s) => !s.visualCue?.painted);
          const label = destination(group);
          return (
            <div
              key={group[0]!.target}
              className="flex min-h-11 min-w-0 items-center justify-between gap-1.5"
            >
              <div className="min-w-0">
                <p className="truncate text-ink-100" title={name}>
                  {name}
                </p>
                <p className="text-ink-300 tabular-nums">
                  {label} ·{" "}
                  {waiting.length
                    ? waiting.length === group.length
                      ? "Sending…"
                      : "Waiting for " + destination(waiting)
                    : Math.ceil(cue.remainingMs / 1000) + "s"}
                </p>
              </div>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-ink-600 px-2 py-2 text-ink-100 hover:bg-ink-800 disabled:opacity-50"
                aria-label={"Clear visual on " + label}
                disabled={busy}
                onClick={() => void send(group)}
              >
                <Square size={12} /> Clear visual
              </button>
            </div>
          );
        })}
        <div role="status" className="empty:hidden">
          {warning ? (
            <p className="text-amber-200">{warning}</p>
          ) : (
            reason ||
            (!active.length && (message || "One visual at a time per screen"))
          )}
        </div>
      </div>
      {expanded && (
        <fieldset
          disabled={busy || blocked || !!reason || !selected.length}
          className="flex min-w-0 flex-col gap-1.5 disabled:opacity-50"
        >
          {cues.some((c) => c.trackId) && (
            <label className="flex min-h-8 items-center gap-2 text-xs text-ink-200">
              <input
                type="checkbox"
                className="accent-ember-400"
                checked={withSound}
                onChange={(e) => {
                  setWithSound(e.target.checked);
                  dismiss();
                }}
              />
              Include linked sounds
            </label>
          )}
          {cues.map((cue) => {
            const Icon = icons[cue.kind];
            const fallback = withSound && visualSound(selected, cue.id);
            const sound = !!cue.trackId && withSound && !fallback;
            const current = selected.some((s) => s.visualCue?.id === cue.id);
            return (
              <button
                type="button"
                key={cue.id}
                onClick={() =>
                  void send(selected, cue.id, !!cue.trackId && !sound)
                }
                title={fallback || cue.text || cue.name}
                className={
                  "flex min-h-11 min-w-0 items-center gap-2 rounded-lg border bg-ink-850 px-2.5 py-1.5 text-left hover:bg-ink-800 " +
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
                <span aria-hidden className="text-xs text-ink-300 tabular-nums">
                  {cue.durationMs / 1000}s
                </span>
              </button>
            );
          })}
        </fieldset>
      )}
    </section>
  );
}
