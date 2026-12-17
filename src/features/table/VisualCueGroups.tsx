import { Play, Square } from "lucide-react";
import { useState, type ReactNode } from "react";
import { isWeather } from "@/features/scenes/visual-presets";
import type { ScreenSummary, VisualCueGroup } from "@/lib/types";
import { screenNames } from "./now-playing-screens";
import { playingGroup } from "./screen-visuals";
import type { useVisualDelivery } from "./use-visual-delivery";

type Cues = NonNullable<ScreenSummary["visualCues"]>;
type GroupControls = {
  selected: ScreenSummary[];
  delivery: ReturnType<typeof useVisualDelivery>;
  blocked: boolean;
  withSound: boolean;
  issues: Map<string, string>;
  cues: Cues;
  renderCue: (cue: Cues[number]) => ReactNode;
};

function Group({
  group,
  keep,
  cues,
  selected,
  delivery,
  blocked,
  withSound,
  issues,
  renderCue,
}: GroupControls & { group: VisualCueGroup; keep: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const together = group.mode === "together";
  const playing = selected.filter((s) => playingGroup(s, group.id));
  const owned = cues.filter((cue) =>
    selected.some((s) =>
      s.activeVisuals?.some(
        (item) =>
          item.id === cue.id && (!together || item.groupId === group.id),
      ),
    ),
  ).length;
  const solos = together
    ? selected.filter((s) =>
        s.activeVisuals?.some(
          (item) => !item.groupId && cues.some((cue) => cue.id === item.id),
        ),
      )
    : [];
  const issue = issues.get(group.id);
  const stop = playing.length > 0;
  const solo = solos.length
    ? "Playing separately on " +
      screenNames(solos.map((s) => s.target)) +
      "." +
      (stop ? " Group Stop leaves these cues running." : "")
    : undefined;
  const partial = stop && playing.length < selected.length;
  const targets = playing.map((s) => s.target);
  const label = stop
    ? "Stop " + group.name + " on " + screenNames(targets)
    : "Play " + group.name + " together";
  return (
    <div
      role="group"
      aria-label={group.name}
      className="flex min-w-0 flex-col gap-1.5 border-t border-ink-800 pt-1"
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-label={(expanded ? "Collapse " : "Expand ") + group.name}
          aria-description={[
            owned + " of " + cues.length + " cues active",
            solo,
          ]
            .filter(Boolean)
            .join(". ")}
          title={solo}
          aria-expanded={expanded}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium text-ink-100"
          onClick={() => setExpanded(!expanded)}
        >
          <span aria-hidden className="w-3 shrink-0 text-center text-ink-300">
            {expanded ? "▾" : "▸"}
          </span>
          <span className="min-w-0 flex-1 break-words">{group.name}</span>
          <span
            aria-hidden
            className={
              "w-10 shrink-0 text-right text-xs tabular-nums " +
              (owned ? "text-ember-300" : "text-ink-300")
            }
          >
            {owned || solo ? owned + "/" : ""}
            {cues.length}
            {solo && (
              <span className="block text-[11px] leading-3 text-ember-300">
                Solo
              </span>
            )}
          </span>
        </button>
        {together && (
          <button
            type="button"
            aria-label={label}
            aria-description={stop ? solo : issue}
            title={(!stop && issue) || label}
            disabled={delivery.busy || (!stop && (blocked || !!issue))}
            className={
              "flex h-9 w-22 shrink-0 items-center justify-center gap-1.5 rounded-lg border bg-ink-850 text-xs font-medium enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50 " +
              (stop
                ? "border-ember-400 text-ember-300"
                : "border-ink-600 text-ink-100")
            }
            onClick={() => {
              if (stop) void delivery.send(playing, { stopGroupId: group.id });
              else
                void delivery.send(selected, {
                  groupId: group.id,
                  ...(keep && { holdWeather: true }),
                  visualOnly: !withSound,
                });
            }}
          >
            {stop ? (
              <Square size={12} fill="currentColor" />
            ) : (
              <Play size={14} />
            )}
            <span>
              {stop ? "Stop" : "Play all"}
              {partial && (
                <span className="block text-[11px] leading-3 tabular-nums">
                  {targets.length <= 2
                    ? "TV " + targets.join(", ")
                    : targets.length + " TVs"}
                </span>
              )}
            </span>
          </button>
        )}
      </div>
      {expanded && cues.map(renderCue)}
    </div>
  );
}

/** Grouping belongs to the confirmed picture so
 * rearranging an editor draft cannot move the live controls. */
export function VisualCueGroups({
  groups = [],
  ...props
}: GroupControls & { groups?: VisualCueGroup[] }) {
  const [keep, setKeep] = useState(false);
  const { cues, delivery, blocked, renderCue } = props;
  const sections = groups
    .map((group) => ({
      group,
      members: cues.filter((cue) => cue.groupId === group.id),
    }))
    .filter(({ members }) => members.length);
  if (!sections.length) return cues.map(renderCue);
  const weather = sections.some(
    ({ group, members }) =>
      group.mode === "together" && members.some((cue) => isWeather(cue.kind)),
  );
  return (
    <>
      {weather && (
        <label className="flex min-h-8 items-center gap-2 text-xs text-ink-200">
          <input
            type="checkbox"
            className="accent-ember-400"
            checked={keep}
            disabled={blocked || delivery.busy}
            onChange={(e) => {
              setKeep(e.target.checked);
              delivery.dismiss();
            }}
          />
          Keep weather on with Play all
        </label>
      )}
      {sections.map(({ group, members }) => (
        <Group
          {...props}
          key={group.id}
          group={group}
          keep={keep}
          cues={members}
        />
      ))}
      {cues
        .filter((cue) => !groups.some((g) => g.id === cue.groupId))
        .map(renderCue)}
    </>
  );
}
