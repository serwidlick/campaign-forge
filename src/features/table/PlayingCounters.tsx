import { useState, useEffect } from "react";
import { Dices, Minus, Plus, RotateCcw } from "lucide-react";
import { rollDice } from "@/features/scenes/dice";
import { choice, field } from "@/features/scenes/scene-style";
import type { SceneItem } from "@/features/scenes/model";
import type { PrivateRolls, RunningScene } from "./use-running-scene";

type Props = { item: SceneItem; running: RunningScene; label: string };
const tap = choice + " min-h-8 aria-disabled:opacity-40";
export function ProgressControl({ item, running, label }: Props) {
  const total = item.progress?.total ?? 6;
  const bound = running.map.progressValue(item);
  const step = (step: number | "reset") =>
    running.map.submit({ id: item.id, kind: "progress", step });
  return (
    <div role="group" aria-label={label} className="space-y-1">
      <div className="flex min-w-0 items-center justify-between">
        <span className="truncate font-medium text-ink-100" title={label}>
          {label}
        </span>
        <button
          type="button"
          className={tap}
          aria-label="Reset progress"
          title="Reset progress"
          aria-disabled={!bound}
          onClick={() => bound && step("reset")}
        >
          <RotateCcw size={13} />
          Reset
        </button>
      </div>
      <div className="flex items-center justify-between rounded-md border border-ink-700 bg-ink-950">
        <button
          type="button"
          className={tap + " w-11"}
          aria-label="Decrease progress"
          aria-disabled={!bound}
          onClick={() => bound && step(-1)}
        >
          <Minus size={16} />
        </button>
        <output className="text-sm font-medium tabular-nums text-ink-100">
          {bound} / {total}
        </output>
        <button
          type="button"
          className={tap + " w-11"}
          aria-label="Increase progress"
          aria-disabled={bound >= total}
          onClick={() => bound < total && step(1)}
        >
          <Plus size={16} />
        </button>
      </div>
      <progress
        aria-label={label}
        className="block h-1.5 w-full appearance-none overflow-hidden rounded-full [&::-moz-progress-bar]:bg-ember-400 [&::-webkit-progress-bar]:bg-ink-700 [&::-webkit-progress-value]:bg-ember-400"
        value={bound}
        max={total}
      />
    </div>
  );
}

function result({ sides, values }: NonNullable<SceneItem["dice"]>) {
  return (
    values.length +
    "d" +
    sides +
    " = " +
    values.reduce((sum, value) => sum + value, 0)
  );
}

export function DiceControl({
  item,
  running,
  label,
  dice,
}: Props & { dice: PrivateRolls }) {
  const [count, setCount] = useState(item.dice?.values.length ?? 1);
  const [sides, setSides] = useState(item.dice?.sides ?? 20);
  const roll = dice.rolls[item.id];
  const { map } = running;
  const [clearable, setClearable] = useState(item.dice);
  useEffect(() => {
    const timer = window.setTimeout(() => setClearable(item.dice), 450);
    return () => window.clearTimeout(timer);
  }, [item.dice]);
  const discard = () => roll && dice.discard(item.id, roll.token);
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="font-medium text-ink-100">{label}</span>
        <span className="text-ink-300">
          On screen · {item.dice ? result(item.dice) : "Ready"}
        </span>
      </div>
      <div className="flex gap-1.5">
        <select
          className={field}
          aria-label="Number of dice"
          value={count}
          onChange={(e) => setCount(Number(e.target.value))}
        >
          {Array.from({ length: 10 }, (_, i) => (
            <option key={i} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
        <select
          className={field}
          aria-label="Die type"
          value={sides}
          onChange={(e) => setSides(Number(e.target.value))}
        >
          {[4, 6, 8, 10, 12, 20, 100].map((d) => (
            <option key={d} value={d}>
              d{d}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap justify-between gap-1">
        <button
          type="button"
          className={tap + " text-ember-300"}
          disabled={!!roll}
          onClick={() =>
            dice.keep(
              item.id,
              { sides, values: rollDice(count, sides) },
              running.split ? running.screens[0] : undefined,
            )
          }
        >
          <Dices size={15} />
          Roll privately
        </button>
        <button
          type="button"
          className={tap}
          aria-label="Clear public result"
          disabled={
            !item.dice ||
            clearable !== item.dice ||
            map.hasPending(item.id) ||
            !!roll
          }
          onClick={() => map.submit({ kind: "dice", id: item.id })}
        >
          Clear public result
        </button>
      </div>
      {roll && (
        <div className="space-y-1 rounded-md border border-ink-700 bg-ink-950 p-2">
          <p aria-live="polite" className="break-words text-amber-200">
            Private · {result(roll.dice)}
          </p>
          {roll.dice.values.length > 1 && (
            <p className="break-words text-ink-300">
              {roll.dice.values.join(" + ")}
            </p>
          )}
          <div className="flex flex-wrap justify-between gap-1">
            <button
              className={tap}
              type="button"
              disabled={map.hasPending(item.id)}
              onClick={discard}
            >
              Discard roll
            </button>
            <button
              type="button"
              className={tap + " bg-ember-500/15 text-ember-300"}
              disabled={map.hasPending(item.id)}
              onClick={() =>
                map.submit(
                  { kind: "dice", id: item.id, dice: roll.dice },
                  undefined,
                  discard,
                )
              }
            >
              Show result
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
