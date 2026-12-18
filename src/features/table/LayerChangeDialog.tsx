import { useLayoutEffect, useRef, useState } from "react";
import type { SceneItem } from "@/features/scenes/model";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { choice, field } from "@/features/scenes/scene-style";
import { readWorldDate } from "@/features/timeline/calendar-model";
import { useCampaignStore } from "@/stores/campaign-store";
import { errorMessage } from "@/lib/tauri";
import type { SceneChange } from "./scene-change";
import { screenNames } from "./now-playing-screens";
import type { RunningScene } from "./use-running-scene";

type Change = Exclude<SceneChange, { kind: "dice" | "progress" }>;
export function LayerChangeDialog({
  initial,
  discardsRoll,
  items,
  run,
  label,
  close,
}: {
  initial: Change;
  discardsRoll: boolean;
  items: SceneItem[];
  run: RunningScene;
  label: (i: SceneItem) => string;
  close: () => void;
}) {
  const [change, setChange] = useState(initial);
  // An identical-looking replacement must not inherit an open change.
  const picture = JSON.stringify([
    run.scope,
    run.screens.map((s) => s.revision),
  ]);
  const [opened] = useState(picture);
  const checking = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => checking.current?.abort(), [picture]);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const events = useCampaignStore((s) => s.elements).filter(
    (e) => e.type === "event" && !("fog" in e) && readWorldDate(e.when),
  );
  const item = items.find((i) => i.id === change.id)!;
  const current = run.map.confirmed;
  const valid =
    opened === picture &&
    current &&
    JSON.stringify(current.items) === JSON.stringify(items) &&
    run.editable;
  const title =
    change.kind === "date"
      ? "Calendar display"
      : change.kind === "caption"
        ? "Edit caption"
        : change.kind === "replace"
          ? "Replace layer"
          : change.kind === "hide"
            ? "Hide layer"
            : "Reveal layer";
  const hidden = items.filter((i) => i.hidden && !i.locked);
  const pauseClock = items.some(
    (i) => i.id === item.id && !i.hidden && i.kind === "countdown",
  );
  const pending = !!run.map.queued;
  const disabled = loading || pending;
  async function apply() {
    if (!valid || run.map.unsettled || checking.current) return;
    const attempt = new AbortController();
    checking.current = attempt;
    setLoading(true);
    setProblem("");
    try {
      const approval = await run.map.approve(change);
      if (!attempt.signal.aborted) run.map.submit(change, approval, close);
    } catch (err) {
      if (!attempt.signal.aborted) setProblem(errorMessage(err));
    } finally {
      checking.current = null;
      setLoading(false);
    }
  }
  function dismiss() {
    checking.current?.abort();
    close();
  }
  return (
    <SceneDialog title={title} close={dismiss} width="w-[min(94vw,32rem)]">
      <div>
        <p className="font-medium text-ink-100 break-words">{label(item)}</p>
        <p className="text-xs text-ink-300">{screenNames(run.targets)}</p>
      </div>
      {change.kind === "caption" && (
        <label className="block space-y-1">
          <span>Caption</span>
          <textarea
            aria-label="Caption"
            className={field}
            rows={5}
            data-scene-focus
            disabled={disabled}
            value={change.text}
            onChange={(e) => setChange({ ...change, text: e.target.value })}
          />
        </label>
      )}
      {change.kind === "replace" && (
        <label className="block space-y-1">
          Replace with
          <select
            className={field}
            data-scene-focus
            disabled={disabled}
            value={change.replacement}
            onChange={(e) =>
              setChange({ ...change, replacement: e.target.value })
            }
          >
            {hidden.map((i) => (
              <option value={i.id} key={i.id}>
                {label(i)}
              </option>
            ))}
          </select>
          <span className="block text-xs text-ink-300">
            The prepared layer appears in its own frame.
          </span>
        </label>
      )}
      {change.kind === "date" && (
        <label className="block space-y-1">
          Calendar display
          <select
            className={field}
            data-scene-focus
            disabled={disabled}
            value={change.sourceId ?? ""}
            onChange={(e) =>
              setChange({ ...change, sourceId: e.target.value || null })
            }
          >
            <option value="">Current world date</option>
            {events.map((e) => (
              <option value={e.id} key={e.id}>
                Days to {e.name}
              </option>
            ))}
          </select>
          <span className="block text-xs text-ink-300">
            The TV will show the chosen event's name and day count, even if its
            page is private.
          </span>
        </label>
      )}
      {discardsRoll && (
        <p className="text-amber-200">
          Hiding these dice discards their private roll.
        </p>
      )}
      {pauseClock && (
        <p className="text-amber-200">
          Hiding this clock resets it to its full duration.
        </p>
      )}
      <p className="text-xs text-ink-300">
        Applying this change ends temporary timers and marks. Effects anchored
        to a hidden layer may stop.
      </p>
      {((!valid && !disabled) || problem || run.map.problem) && (
        <p role="alert" className="text-amber-200">
          {problem ||
            run.map.problem ||
            "The picture changed. Cancel and check the screens."}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={choice} onClick={dismiss}>
          {pending ? "Close" : "Cancel"}
        </button>
        <button
          type="button"
          className={choice + " bg-ember-500/15 text-ember-300"}
          disabled={!valid || disabled || run.map.unsettled}
          onClick={(event) => {
            if (event.detail < 2) void apply();
          }}
        >
          {pending ? "Applying…" : loading ? "Checking…" : "Apply"}
        </button>
      </div>
    </SceneDialog>
  );
}
export type LayerChange = Change;
