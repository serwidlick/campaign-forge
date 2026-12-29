import { useState, type FormEvent } from "react";

import { Button } from "@/components/Button";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { diceProblem, parseDice } from "@/lib/dice.js";
import { errorMessage, rolls } from "@/lib/tauri";
import type { RollSees } from "@/lib/types";
import { useTableStore } from "@/stores/table-store";

import { candidateKey, candidateLabel } from "./roll-model";
import { RollRequests } from "./RollRequests";
import { useRollPeople } from "./use-roll-people";

const FIELD =
  "mt-1 block w-full rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-sm text-ink-100 outline-none focus:border-ember-500";

const SEES: { id: RollSees; label: string; hint: string }[] = [
  { id: "player", label: "Only me", hint: "Each player sees their own." },
  {
    id: "everyone",
    label: "Everyone",
    hint: "Each result appears at the table as it arrives.",
  },
  {
    id: "hidden",
    label: "Hidden from the player",
    hint: "The host rolls, and they see “Sent to the GM”.",
  },
];

function badDice(text: string): string | null {
  if (parseDice(text)) return null;
  return diceProblem(text) ?? "Write the dice as d20 or 2d6+1.";
}

/** Asks players for a roll, and shows what comes back. */
export function RollDialog({
  person,
  close,
}: {
  /** The roster key of whoever's card this came from, ticked to start. */
  person?: string;
  close: () => void;
}) {
  const { people, error: peopleError, reload } = useRollPeople();
  const open = useTableStore((s) => s.hostRolls?.length ?? 0);
  const [label, setLabel] = useState("");
  const [dice, setDice] = useState("d20");
  const [sees, setSees] = useState<RollSees>("player");
  const [needed, setNeeded] = useState("");
  // What the GM has ticked or unticked; the rest follow `person`.
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = (people ?? []).filter(
    (c) => picked[candidateKey(c)] ?? c.person === person,
  );

  async function ask(event: FormEvent) {
    event.preventDefault();
    const target = needed.trim() ? Number(needed) : null;
    const problem = !label.trim()
      ? "Say what to roll for."
      : (badDice(dice) ??
        (target !== null && !Number.isInteger(target)
          ? "The number they need is a whole number."
          : chosen.length === 0
            ? "Choose who rolls."
            : null));
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      await rolls.act({
        do: "ask",
        label,
        dice,
        sees,
        needed: target,
        // With the person, so that it can't reach whoever plays the
        // character by now.
        who: chosen.map(({ character, person }) =>
          character ? { character, person } : { person },
        ),
      });
      setLabel("");
      setNeeded("");
    } catch (err) {
      setError(errorMessage(err));
      reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <SceneDialog title="Ask for a roll" close={close} emergency={null}>
      <form onSubmit={(e) => void ask(e)} className="space-y-3">
        <div className="flex flex-wrap gap-3">
          <label className="min-w-40 flex-1 text-xs text-ink-300">
            What for
            <input
              data-scene-focus
              value={label}
              maxLength={60}
              placeholder="Perception"
              onChange={(e) => setLabel(e.target.value)}
              className={FIELD}
            />
          </label>
          <label className="w-24 text-xs text-ink-300">
            Dice
            <input
              value={dice}
              maxLength={24}
              spellCheck={false}
              onChange={(e) => setDice(e.target.value)}
              className={FIELD}
            />
          </label>
        </div>
        <fieldset>
          <legend className="text-xs text-ink-300">Who rolls</legend>
          {people?.length === 0 && (
            <p className="mt-1 text-xs text-ink-400">
              No players are at the table yet.
            </p>
          )}
          <div className="mt-1 max-h-48 space-y-1 overflow-y-auto">
            {people?.map((c) => {
              const key = candidateKey(c);
              return (
                <label key={key} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-ember-500"
                    checked={chosen.includes(c)}
                    onChange={(e) =>
                      setPicked({ ...picked, [key]: e.target.checked })
                    }
                  />
                  <span className="min-w-0 break-words">
                    {candidateLabel(c)}
                  </span>
                  {!c.ready && (
                    <span className="text-xs text-amber-300">
                      app needs an update
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-xs text-ink-300">Who sees the results</legend>
          <div className="mt-1 space-y-1">
            {SEES.map((s) => (
              <label key={s.id} className="flex items-baseline gap-2">
                <input
                  type="radio"
                  name="roll-sees"
                  className="accent-ember-500"
                  checked={sees === s.id}
                  onChange={() => setSees(s.id)}
                />
                <span>
                  {s.label}{" "}
                  <span className="text-xs text-ink-400">{s.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block text-xs text-ink-300">
          Number they need (optional). Only GMs ever see it.
          <input
            value={needed}
            inputMode="numeric"
            maxLength={6}
            onChange={(e) => setNeeded(e.target.value)}
            className={`${FIELD} max-w-24`}
          />
        </label>
        {(error ?? peopleError) && (
          <p role="alert" className="text-xs text-red-300">
            {error ?? peopleError}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            Ask
          </Button>
        </div>
      </form>
      {open > 0 && <RollRequests />}
    </SceneDialog>
  );
}
