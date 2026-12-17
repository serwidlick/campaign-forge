import { useContext, useState } from "react";
import { Dices, Minus, Plus, RotateCcw } from "lucide-react";
import { useCampaignStore } from "@/stores/campaign-store";
import { audienceOf } from "@/features/table/players-model";
import { readWorldDate } from "@/features/timeline/calendar-model";
import type { SceneItem } from "./model";
import { SceneChecks } from "./scene-checks";
import { choice, field } from "./scene-style";
import { rollDice } from "./dice";
import { CounterNumber } from "./CounterNumber";

type Controls = {
  item: SceneItem;
  change: (patch: Partial<SceneItem>, merge?: boolean | string) => void;
  endBurst?: () => void;
  live: boolean;
};

function Progress({ item, change, endBurst }: Controls) {
  const { value, total } = item.progress ?? { value: 0, total: 6 };

  const step = (next: number) => change({ progress: { total, value: next } });
  return (
    <div className="space-y-2">
      <label className="block space-y-1">
        <span>Public label</span>
        <input
          className={field}
          value={item.text ?? ""}
          maxLength={64}
          placeholder="Progress"
          onChange={(e) => change({ text: e.target.value }, "label-" + item.id)}
          onBlur={endBurst}
        />
      </label>
      <div className="flex items-center justify-between gap-1">
        <label className="flex min-w-0 items-center gap-2">
          Target
          <CounterNumber
            label="Target"
            value={total}
            maximum={9999}
            className="max-w-20"
            commit={(n) => {
              change({ progress: { value: Math.min(value, n), total: n } });
              endBurst?.();
            }}
          />
        </label>
        <button
          className={choice}
          type="button"
          disabled={!value}
          onClick={() => step(0)}
        >
          <RotateCcw size={14} />
          Reset progress
        </button>
      </div>
      <progress
        value={value}
        max={total}
        aria-label="Progress"
        className="block h-1.5 w-full accent-ember-400"
      />
      <div className="flex items-center justify-between rounded-md border border-ink-700">
        <button
          type="button"
          className={choice + " size-9"}
          disabled={value <= 0}
          aria-label="Decrease progress"
          onClick={() => step(value - 1)}
        >
          <Minus size={16} />
        </button>
        <span className="text-sm tabular-nums">
          {value} / {total}
        </span>
        <button
          type="button"
          className={choice + " size-9"}
          disabled={value >= total}
          aria-label="Increase progress"
          onClick={() => step(value + 1)}
        >
          <Plus size={16} />
        </button>
      </div>
    </div>
  );
}

function Dice({ item, change, live }: Controls) {
  const [sides, setSides] = useState(item.dice?.sides ?? 20);
  const [count, setCount] = useState(item.dice?.values.length ?? 1);
  // An unchosen result never enters the scene, draft history or host commands.
  const [roll, setRoll] = useState<number[]>();
  return (
    <div className="space-y-2">
      <div className="flex gap-1.5">
        <select
          className={field}
          aria-label="Number of dice"
          value={count}
          onChange={(e) => {
            setCount(Number(e.target.value));
            setRoll(undefined);
          }}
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
          onChange={(e) => {
            setSides(Number(e.target.value));
            setRoll(undefined);
          }}
        >
          {[4, 6, 8, 10, 12, 20, 100].map((d) => (
            <option key={d} value={d}>
              d{d}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          className={choice + " text-ember-300"}
          onClick={() => setRoll(rollDice(count, sides))}
        >
          <Dices size={16} />
          Roll privately
        </button>
        {item.dice && (
          <button
            className={choice}
            type="button"
            onClick={() => change({ dice: undefined })}
          >
            Clear result
          </button>
        )}
      </div>
      {roll && (
        <div className="space-y-1 rounded border border-ink-700 p-2">
          <p aria-live="polite" className="break-words text-sm tabular-nums">
            Private · {roll.join(" + ")} ={" "}
            <strong>{roll.reduce((a, b) => a + b, 0)}</strong>
          </p>
          <button
            type="button"
            className={choice + " w-full bg-ember-500/15 text-ember-300"}
            onClick={() => {
              change({ dice: { sides, values: roll } });
              setRoll(undefined);
            }}
          >
            {live ? "Show result live" : "Use result in scene"}
          </button>
        </div>
      )}
      <p className="text-ink-400">
        Players see the dice count, type and total. A chosen result stays in the
        scene until cleared.
      </p>
    </div>
  );
}

function WorldDate({ item, change }: Controls) {
  const elements = useCampaignStore((s) => s.elements);
  const checks = useContext(SceneChecks);
  const display = checks.layouts.find((l) => l.itemId === item.id)?.displayText;
  const events = elements.filter(
    (e) =>
      e.type === "event" &&
      e.shared === true &&
      !("fog" in e) &&
      audienceOf(e)?.length === 0 &&
      readWorldDate(e.when),
  );
  return (
    <div className="space-y-2">
      <label className="block space-y-1">
        <span>Calendar display</span>
        <select
          value={item.sourceId ?? ""}
          className={field}
          onChange={(e) => change({ sourceId: e.target.value || null })}
        >
          <option value="">Current world date</option>
          {item.sourceId && !events.some((e) => e.id === item.sourceId) && (
            <option disabled value={item.sourceId}>
              Event unavailable
            </option>
          )}
          {events.map((e) => (
            <option value={e.id} key={e.id}>
              Days to {e.name}
            </option>
          ))}
        </select>
      </label>
      {display && (
        <p className="whitespace-pre-line break-words text-sm text-ink-100">
          {display}
        </p>
      )}
      <p className="text-ink-400">
        Set today in Calendar settings. Only dated events shared with everyone
        can be displayed.
      </p>
    </div>
  );
}

export function CounterControls(props: Controls) {
  switch (props.item.kind) {
    case "date":
      return <WorldDate {...props} />;
    case "progress":
      return <Progress {...props} />;
    case "dice":
      return <Dice {...props} />;
    default:
      return null;
  }
}
