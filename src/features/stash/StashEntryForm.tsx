import { useState } from "react";

import { Button } from "@/components/Button";
import type { StashFields } from "@/lib/stash-types";
import { useCampaignStore } from "@/stores/campaign-store";

import { fieldsOf, publicName, type EntryDraft } from "./stash-model";
import { AREA, FIELD, LABEL } from "./styles";

/** Adds an entry or changes one. Shows what players will call it. */
export function StashEntryForm({
  start,
  units,
  locked,
  submit,
  onSave,
  onCancel,
}: {
  start: EntryDraft;
  units: readonly string[];
  locked: boolean;
  submit: string;
  onSave: (fields: StashFields) => Promise<void>;
  onCancel: () => void;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const [draft, setDraft] = useState(start);
  const [problem, setProblem] = useState<string | null>(null);
  const items = elements.filter((e) => e.type === "item");
  const linked = items.find((e) => e.id === draft.item);
  const called = publicName(draft, elements);
  // Only a name the GM typed or a title everyone can read already: a private
  // title is never suggested as the public name.
  const hidden = !!linked && !draft.name.trim() && called !== linked.name;
  const set = (patch: Partial<EntryDraft>) => {
    setProblem(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const coins = [
    ...units,
    ...Object.keys(draft.coins).filter((unit) => !units.includes(unit)),
  ];
  return (
    <form
      className="space-y-3 rounded-md border border-ink-700 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = fieldsOf(draft);
        if (typeof fields === "string") setProblem(fields);
        else void onSave(fields);
      }}
    >
      <div role="group" aria-label="What it is" className="flex gap-4">
        {[false, true].map((coin) => (
          <label key={String(coin)} className="flex items-center gap-1.5">
            <input
              type="radio"
              checked={draft.coin === coin}
              onChange={() => set({ coin })}
            />
            {coin ? "Coins" : "Item"}
          </label>
        ))}
      </div>
      {!draft.coin && (
        <label className={LABEL}>
          Item page
          <select
            value={draft.item}
            onChange={(e) => set({ item: e.target.value })}
            className={`mt-1 block w-full ${FIELD}`}
          >
            <option value="">None</option>
            {draft.item && !linked && (
              <option value={draft.item}>A page that is missing</option>
            )}
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={LABEL}>
        Name for the players
        <input
          value={draft.name}
          maxLength={200}
          placeholder={draft.coin || draft.item ? called : "Rope, 50 ft"}
          onChange={(e) => set({ name: e.target.value })}
          className={`mt-1 block w-full ${FIELD}`}
        />
      </label>
      {(draft.item || draft.name.trim() || draft.coin) && (
        <p className="text-xs text-ink-400">
          Players will see <strong className="text-ink-200">{called}</strong>.
          {hidden &&
            " The page isn’t shared with everyone, so its title stays with you. Give it a name above if you like."}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {draft.coin ? (
          coins.map((unit) => (
            <label key={unit} className={LABEL}>
              {unit}
              <input
                type="number"
                min={0}
                value={draft.coins[unit] ?? ""}
                onChange={(e) =>
                  set({ coins: { ...draft.coins, [unit]: e.target.value } })
                }
                className={`mt-1 block w-24 ${FIELD}`}
              />
            </label>
          ))
        ) : (
          <label className={LABEL}>
            Quantity
            <input
              type="number"
              min={1}
              value={draft.qty}
              onChange={(e) => set({ qty: e.target.value })}
              className={`mt-1 block w-24 ${FIELD}`}
            />
          </label>
        )}
        {!draft.coin && (
          <label className={LABEL}>
            Weight
            <input
              value={draft.weight}
              maxLength={200}
              onChange={(e) => set({ weight: e.target.value })}
              className={`mt-1 block w-24 ${FIELD}`}
            />
          </label>
        )}
      </div>
      <label className={LABEL}>
        Notes for the players
        <textarea
          value={draft.notes}
          rows={2}
          onChange={(e) => set({ notes: e.target.value })}
          className={`mt-1 block w-full ${AREA}`}
        />
      </label>
      <label className={LABEL}>
        Your notes (never shown to players)
        <textarea
          value={draft.gmNotes}
          rows={2}
          onChange={(e) => set({ gmNotes: e.target.value })}
          className={`mt-1 block w-full ${AREA}`}
        />
      </label>
      {problem && (
        <p role="alert" className="text-red-300">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={locked}>
          {submit}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
