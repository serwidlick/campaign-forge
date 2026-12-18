import { useEffect, useState } from "react";
import { ChevronDown, LockKeyhole } from "lucide-react";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { describe, type SceneItem } from "@/features/scenes/model";
import { choice, field } from "@/features/scenes/scene-style";
import { DiceControl, ProgressControl } from "./PlayingCounters";
import { ReviewLayer, type LayerChange } from "./ReviewLayer";
import { LiveCountdowns } from "./LiveCountdowns";
import { SaveLiveScene } from "./SaveLiveScene";
import { CampaignActions } from "./CampaignActions";
import { screenNames } from "./now-playing-screens";
import type { SceneTarget } from "./use-scene-target";
import type { PrivateRolls, RunningScene } from "./use-running-scene";
import type { ScreenSummary } from "@/lib/types";

export function SceneControls({
  live,
  dice,
  running: run,
  switching,
  watch,
}: {
  live: SceneTarget;
  dice: PrivateRolls;
  running: RunningScene;
  switching: boolean;
  watch: (s: ScreenSummary) => void;
}) {
  const {
    target,
    playback: { controller, status, setError, sending },
  } = live;
  const { map, screens, editable } = run;
  const [split, setSplit] = useState<ScreenSummary>();
  const [edit, setEdit] = useState<{
    change: LayerChange;
    items: SceneItem[];
  }>();
  const [reveal, setReveal] = useState("");
  const items = map.confirmed?.items ?? [];
  const confirmed = map.confirmed;
  useEffect(() => {
    if (!confirmed || switching) return;
    for (const [id, roll] of Object.entries(dice.rolls)) {
      if (
        !confirmed.items.some(
          (i) => i.kind === "dice" && !i.hidden && i.id === id,
        )
      )
        dice.discard(id, roll.token);
    }
  }, [confirmed, dice, switching]);
  const visible = items.filter((i) => !i.hidden);
  const hidden = items.filter((i) => i.hidden && !i.locked);
  const selected = hidden.find((i) => i.id === reveal) ?? hidden[0];
  const label = (i: SceneItem) => {
    const name = describe(i, map.sources).label;
    return items.filter(
      (o) => o.kind === i.kind && describe(o, map.sources).label === name,
    ).length > 1
      ? name + " · " + (items.findIndex((o) => o.id === i.id) + 1)
      : name;
  };
  function open(change: LayerChange) {
    map.dismiss();
    setEdit({ change, items });
  }
  if (!target || !status) return null;
  const group = target.picture;
  const gated =
    run.disabled ||
    switching ||
    sending ||
    group.some((s) => s.pendingPlayback);
  const locked =
    run.restriction ||
    (!status.sceneControls && "Update the host to use scene controls.");
  const haveClocks = group.some((s) => s.countdowns?.length);
  if (
    !edit &&
    !split &&
    !haveClocks &&
    !items.length &&
    !run.failed &&
    !map.problem &&
    !run.info &&
    !group.some((s) => s.variant)
  )
    return null;
  return (
    <section
      aria-label="Scene controls"
      className="flex min-w-0 shrink-0 flex-col gap-2 text-xs"
    >
      <header className="flex min-w-0 flex-col">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-1">
          <h3 className="font-serif text-base font-bold text-ink-100">
            Scene controls
          </h3>
          <SaveLiveScene
            controller={controller}
            screens={group}
            disabled={gated || map.unsettled}
          />
        </div>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-1 gap-y-1.5">
          <span
            role="status"
            className="min-w-0 flex-1 truncate text-ink-300"
            title={target.label}
          >
            {map.queued > 0
              ? map.queued + " pending"
              : screenNames(run.targets)}
          </span>
          {group.length > 1 && (
            <select
              aria-label="Picture destination"
              className={field + " max-w-32 text-xs"}
              value={run.split ?? 0}
              disabled={gated || map.unsettled}
              onChange={(e) => {
                const single = group.find(
                  (s) => s.target === Number(e.target.value),
                );
                if (single) setSplit(single);
                else dice.protect(() => run.chooseScreen());
              }}
            >
              <option value={0}>Whole Show</option>
              {group.map((s) => (
                <option key={s.target} value={s.target}>
                  Screen {s.target} only
                </option>
              ))}
            </select>
          )}
        </div>
      </header>
      {split && (
        <SceneDialog
          title={"Change Screen " + split.target + " only?"}
          close={() => setSplit(undefined)}
        >
          <p>
            Your first picture change will split this TV into a separate Show.
            Its clocks keep their current time. Other TVs keep their picture. To
            reunite them, preview and show the chosen scene on all screens
            again.
          </p>
          <p>
            Until the split, countdowns, visual cues and the mixer still address
            the whole Show.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className={choice}
              data-scene-focus
              onClick={() => setSplit(undefined)}
            >
              Cancel
            </button>
            <button
              type="button"
              className={choice + " bg-ember-500/15 text-ember-300"}
              disabled={
                gated ||
                !group.some(
                  (s) =>
                    s.target === split.target && s.revision === split.revision,
                )
              }
              onClick={() => {
                setSplit(undefined);
                dice.protect(() => {
                  run.chooseScreen(split.target);
                  watch(split);
                });
              }}
            >
              Use Screen {split.target}
            </button>
          </div>
        </SceneDialog>
      )}
      {run.split && (
        <p className="text-amber-200">
          Only picture changes split this TV. Clocks and cues still control the
          whole Show.
        </p>
      )}
      {(map.problem || run.failed || run.info || locked) && (
        <div className="rounded-md bg-ink-950 p-2 break-words text-amber-200">
          <p role="status">
            {map.problem ||
              run.info ||
              (run.failed ? "Could not read this picture." : locked)}
          </p>
          <button
            className={choice}
            type="button"
            onClick={() => {
              map.dismiss();
              run.setInfo("");
              if (run.failed) run.retry();
              void controller.poll();
            }}
          >
            Check screens
          </button>
        </div>
      )}
      {visible
        .filter((i) => ["dice", "progress", "date"].includes(i.kind))
        .map((item) => (
          <fieldset
            key={item.id}
            disabled={!editable || gated || item.locked}
            className="min-w-0 shrink-0 disabled:opacity-60"
          >
            {item.locked && (
              <span className="flex items-center gap-1 text-ink-300">
                <LockKeyhole size={11} />
                Locked
              </span>
            )}
            {item.kind === "progress" ? (
              <ProgressControl running={run} item={item} label={label(item)} />
            ) : item.kind === "dice" ? (
              <DiceControl
                item={item}
                label={label(item)}
                running={run}
                dice={dice}
              />
            ) : (
              <div className="rounded-md bg-ink-950 p-2">
                <p className="whitespace-pre-line break-words">
                  {screens[0]?.dateLabels?.[item.id] || label(item)}
                </p>
                <button
                  type="button"
                  className={choice + " text-ember-300"}
                  disabled={map.unsettled}
                  onClick={() =>
                    open({
                      id: item.id,
                      kind: "date",
                      sourceId: item.sourceId ?? null,
                    })
                  }
                >
                  Calendar display
                </button>
              </div>
            )}
          </fieldset>
        ))}
      {haveClocks && (
        <LiveCountdowns
          controller={controller}
          epoch={status.epoch}
          screens={group}
          disabled={gated || map.unsettled}
          setError={setError}
        />
      )}
      <CampaignActions
        live={live}
        run={run}
        disabled={
          gated ||
          map.unsettled ||
          !status.sceneControls ||
          group.some(
            (s) => s.display !== "showing" || !!s.pendingPlayback || !!s.failed,
          )
        }
      />
      {selected && (
        <fieldset
          className="flex min-w-0 items-center gap-1"
          disabled={!editable || map.unsettled}
        >
          <select
            aria-label="Hidden layer"
            className={field + " flex-1 text-xs"}
            value={selected.id}
            onChange={(e) => setReveal(e.target.value)}
          >
            {hidden.map((i) => (
              <option key={i.id} value={i.id}>
                {label(i)}
              </option>
            ))}
          </select>
          <button
            className={choice + " border border-ink-700 text-ember-300"}
            type="button"
            onClick={() => open({ kind: "reveal", id: selected.id })}
          >
            Reveal
          </button>
        </fieldset>
      )}
      {visible.length > 0 && (
        <details className="rounded-md border border-ink-700">
          <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between px-2 text-ink-200">
            Layers · {visible.length}
            <ChevronDown size={14} />
          </summary>
          {visible.map((i) => (
            <fieldset
              key={i.id}
              disabled={!editable || map.unsettled || i.locked}
              aria-label={label(i)}
              className="flex min-w-0 flex-wrap items-center gap-1 border-t border-ink-700 p-1.5"
            >
              <span
                className="w-full truncate px-1 text-ink-100"
                title={label(i)}
              >
                {label(i)}
              </span>
              {i.locked ? (
                <span>Locked</span>
              ) : (
                <>
                  {i.kind === "text" && (
                    <button
                      className={choice}
                      type="button"
                      onClick={() =>
                        open({ kind: "caption", id: i.id, text: i.text ?? "" })
                      }
                    >
                      Edit caption
                    </button>
                  )}
                  {(i.kind === "map" || i.kind === "battle") && (
                    <button
                      className={choice}
                      type="button"
                      onClick={() => {
                        watch(screens[0]!);
                        map.select(i.id);
                      }}
                    >
                      Select map
                    </button>
                  )}
                  <button
                    className={choice}
                    type="button"
                    onClick={() => open({ kind: "hide", id: i.id })}
                  >
                    Hide
                  </button>
                  {selected && (
                    <button
                      className={choice}
                      type="button"
                      onClick={() =>
                        open({
                          kind: "replace",
                          id: i.id,
                          replacement: selected.id,
                        })
                      }
                    >
                      Replace
                    </button>
                  )}
                </>
              )}
            </fieldset>
          ))}
        </details>
      )}
      {edit && (
        <ReviewLayer
          discardsRoll={!!dice.rolls[edit.change.id]}
          initial={edit.change}
          items={edit.items}
          run={run}
          label={label}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  );
}
