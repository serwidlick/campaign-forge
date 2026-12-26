import { useState } from "react";

import { Button } from "@/components/Button";
import { characterRoleOf } from "@/lib/types";
import { playersOf } from "@/features/table/players-model";
import {
  Claims,
  chosenAmount,
  coinsText,
  evenShare,
  hasLeft,
} from "@/lib/party-stash.js";
import type { StashEntry } from "@/lib/stash-types";
import { stash as stashApi } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { useStashStore } from "@/stores/stash-store";

import type { RunChange } from "./StashEditor";
import { Amount } from "./StashList";
import { foreignCoins } from "./stash-model";
import { FIELD, LABEL } from "./styles";

/** Hands out some of an entry: to one character, or coins split evenly. In
 *  a campaign without sheets it goes to a player. */
export function StashGive({
  entry,
  campaignId,
  generic,
  locked,
  run,
  onClose,
}: {
  entry: StashEntry;
  campaignId: string;
  generic: boolean;
  locked: boolean;
  run: RunChange;
  onClose: () => void;
}) {
  const campaign = useCampaignStore((s) => s.campaign);
  const elements = useCampaignStore((s) => s.elements);
  const people = generic
    ? playersOf(campaign)
    : elements.filter(
        (e) => e.type === "character" && characterRoleOf(e) === "pc",
      );
  const left = { qty: entry.remainingQty, coins: entry.remainingCoins };
  const [claims] = useState(() => new Claims());
  const [picked, setPicked] = useState(people[0]?.id ?? "");
  const [split, setSplit] = useState(false);
  const [sharers, setSharers] = useState<string[]>(() =>
    people.map((p) => p.id),
  );
  const [qty, setQty] = useState(String(entry.remainingQty ?? 0));
  const [coins, setCoins] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(entry.remainingCoins ?? {}).map(([u, n]) => [
        u,
        String(n),
      ]),
    ),
  );
  const foreign = generic ? [] : foreignCoins(entry.remainingCoins);
  const amount = chosenAmount(left, left.coins ? coins : qty);

  const give = (to: string, what: NonNullable<typeof amount>) =>
    run(async () => {
      await claims.make(
        entry.id,
        generic ? { player: to, ...what } : { character: to, ...what },
        async (claim) => {
          // Kept with the claim: a repeat answers with the first one.
          useStashStore
            .getState()
            .show(await stashApi.give({ campaignId, ...claim }));
          return { state: "done" };
        },
      );
      return stashApi.read();
    }, !generic);

  if (!people.length)
    return (
      <div className="space-y-2 rounded-md border border-ink-700 p-3">
        <p>
          {generic
            ? "Pair a player with their device first, on the Table screen."
            : "There is no player character yet. Set a character’s role to Player character first."}
        </p>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    );
  const chosen = people.filter((p) => sharers.includes(p.id));
  const share = left.coins ? evenShare(left.coins, chosen.length) : {};
  return (
    <form
      className="space-y-3 rounded-md border border-ink-700 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!split) {
          if (amount && picked && (await give(picked, amount))) onClose();
          return;
        }
        // One claim each, so each can be undone. If one fails the ones
        // before it stand, and those people are ticked off here.
        for (const person of chosen) {
          if (!(await give(person.id, { coins: share }))) return;
          setSharers((ids) => ids.filter((id) => id !== person.id));
        }
        onClose();
      }}
    >
      {left.coins && people.length > 1 && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={split}
            onChange={(e) => setSplit(e.target.checked)}
          />
          Split evenly
        </label>
      )}
      {split ? (
        <>
          <div role="group" aria-label="Who shares" className="space-y-1">
            {people.map((person) => (
              <label key={person.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={sharers.includes(person.id)}
                  onChange={(e) =>
                    setSharers((ids) =>
                      e.target.checked
                        ? [...ids, person.id]
                        : ids.filter((id) => id !== person.id),
                    )
                  }
                />
                {person.name}
              </label>
            ))}
          </div>
          <p className="text-ink-400">
            {hasLeft({ coins: share })
              ? `${coinsText(share)} each. What doesn’t divide stays in the stash.`
              : "There isn’t enough for everyone."}
          </p>
        </>
      ) : (
        <>
          <label className={LABEL}>
            Give to
            <select
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
              className={`mt-1 block w-full ${FIELD}`}
            >
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-3">
            {left.coins ? (
              Object.entries(left.coins)
                .filter(([, most]) => most > 0)
                .map(([unit, most]) => (
                  <Amount
                    key={unit}
                    label={unit}
                    of={entry.publicName}
                    most={most}
                    value={coins[unit] ?? "0"}
                    disabled={locked}
                    onChange={(v) => setCoins((c) => ({ ...c, [unit]: v }))}
                  />
                ))
            ) : (
              <Amount
                label="Quantity"
                of={entry.publicName}
                most={left.qty ?? 0}
                value={qty}
                disabled={locked}
                onChange={setQty}
              />
            )}
          </div>
        </>
      )}
      {foreign.length > 0 && (
        <p className="text-xs text-ember-200">
          A character sheet has no place for {foreign.join(", ")}. Edit the
          entry and enter their worth in other coins to hand them out.
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={
            locked || (split ? !hasLeft({ coins: share }) : !amount || !picked)
          }
        >
          {split ? "Split" : "Give"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
