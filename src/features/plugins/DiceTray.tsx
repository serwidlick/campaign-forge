import { useState } from "react";

import { rollDice } from "@/lib/sheet-5e.js";

const DICE = [4, 6, 8, 10, 12, 20, 100] as const;
const KEPT = 8;

interface Roll {
  key: number;
  sides: number;
  result: number;
}

/**
 * The example plugin: dice rolled on this device and shown only here.
 * Nothing is saved or sent, so it works the same for a GM with no table
 * and for a player on a phone.
 */
export function DiceTray() {
  const [rolls, setRolls] = useState<Roll[]>([]);
  const latest = rolls[0];

  function roll(sides: number) {
    const result = rollDice(1, sides)[0] ?? 1;
    setRolls((before) =>
      [{ key: (before[0]?.key ?? 0) + 1, sides, result }, ...before].slice(
        0,
        KEPT,
      ),
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        {DICE.map((sides) => (
          <button
            key={sides}
            type="button"
            onClick={() => roll(sides)}
            className="min-w-14 rounded-md border border-ink-700 bg-ink-900 px-3 py-2 text-sm font-medium text-ink-100 transition-colors hover:border-ember-500 hover:bg-ink-800"
          >
            d{sides}
          </button>
        ))}
      </div>
      <div
        aria-live="polite"
        className="flex min-h-24 items-center gap-4 rounded-lg border border-ink-800 bg-ink-900/60 px-5 py-4"
      >
        {latest ? (
          <>
            <span className="font-serif text-5xl font-semibold text-ember-200">
              {latest.result}
            </span>
            <span className="text-sm text-ink-400">on a d{latest.sides}</span>
          </>
        ) : (
          <span className="text-sm text-ink-500">
            Pick a die. Only you see the result.
          </span>
        )}
      </div>
      {rolls.length > 1 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-500">
          {rolls.slice(1).map((r) => (
            <li key={r.key}>
              d{r.sides}: <span className="text-ink-300">{r.result}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
