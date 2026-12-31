import { useState } from "react";

import { Button } from "@/components/Button";
import type { Combatant } from "@/features/encounters/encounter-model";
import { errorMessage, rolls } from "@/lib/tauri";

import { isOpen, type RowRoll } from "./roll-model";
import { useRollPeople } from "./use-roll-people";

/** Who will be asked for their initiative: every combatant whose player is
 *  at the table, ticked unless the row has a value already or was asked:
 *  asking again replaces the card, and an answer nobody used yet. */
export function AskInitiative({
  encounter,
  combatants,
  asked,
  close,
}: {
  encounter: string;
  combatants: Combatant[];
  /** What was asked for and not used yet, by row. */
  asked: Map<string, RowRoll>;
  close: () => void;
}) {
  const { people, error: peopleError, reload } = useRollPeople();
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = combatants.flatMap((combatant) => {
    const who = people?.find(
      (c) => c.character !== null && c.character === combatant.element,
    );
    if (!who) return [];
    const target = asked.get(combatant.id)?.target;
    const open = target && isOpen(target) ? target : null;
    return [
      {
        combatant,
        who,
        open,
        on: picked[combatant.id] ?? (combatant.initiative === null && !open),
      },
    ];
  });
  const chosen = rows.filter((row) => row.on);

  async function ask() {
    setBusy(true);
    setError(null);
    try {
      await rolls.act({
        do: "ask",
        encounter,
        who: chosen.map(({ combatant, who }) => ({
          character: who.character,
          row: combatant.id,
          had: combatant.initiative,
        })),
      });
      close();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      reload();
    }
  }

  return (
    <div
      role="group"
      aria-label="Ask for initiative"
      className="mt-2 rounded-md border border-ink-700 bg-ink-900 p-3 text-sm text-ink-200"
    >
      {people && rows.length === 0 && (
        <p className="text-xs text-ink-400">
          Nobody here can be asked. A character needs a player who is at the
          table, and must be shared with them.
        </p>
      )}
      <ul className="space-y-1">
        {rows.map(({ combatant: c, who, open, on }) => (
          <li key={c.id}>
            <label className="flex flex-wrap items-center gap-2">
              <input
                type="checkbox"
                className="accent-ember-500"
                checked={on}
                onChange={(e) =>
                  setPicked({ ...picked, [c.id]: e.target.checked })
                }
              />
              {c.name}
              <span className="text-xs text-ink-400">
                {who.personName}
                {c.initiative !== null && `, has ${c.initiative}`}
                {open &&
                  (open.result
                    ? `, answered ${open.result.total}`
                    : ", already asked")}
              </span>
              {!who.ready && (
                <span className="text-xs text-amber-300">
                  app needs an update
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
      {(error ?? peopleError) && (
        <p role="alert" className="mt-2 text-xs text-red-300">
          {error ?? peopleError}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={busy || chosen.length === 0}
          onClick={() => void ask()}
        >
          Ask {chosen.length > 0 && chosen.length}
        </Button>
      </div>
    </div>
  );
}
