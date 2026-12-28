import { useState } from "react";

import { Button } from "@/components/Button";
import { characterRoleOf } from "@/lib/types";
import { playersOf } from "@/features/table/players-model";
import {
  Claims,
  amountText,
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

interface Gift {
  to: string;
  what: NonNullable<ReturnType<typeof chosenAmount>>;
}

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
  // Gifts with no answer, while the stash can't be read either. Nobody knows
  // whether the first one arrived, so they are sent again exactly as they
  // were. Worked out again from what is left, it could be paid twice.
  const [unsure, setUnsure] = useState<Gift[] | null>(null);
  const held = locked || unsure !== null;
  const foreign = generic ? [] : foreignCoins(entry.remainingCoins);
  const amount = chosenAmount(left, left.coins ? coins : qty);

  const give = ({ to, what }: Gift) => {
    let sent: string | undefined;
    return run(
      async () => {
        await claims.make(
          entry.id,
          generic ? { player: to, ...what } : { character: to, ...what },
          async (claim) => {
            sent = claim.id;
            // Kept with the claim: a repeat answers with the first one.
            useStashStore
              .getState()
              .show(await stashApi.give({ campaignId, ...claim }));
            return { state: "done" };
          },
        );
        return stashApi.read();
      },
      !generic,
      (now) => {
        claims.note(now.claims);
        return now.claims.some((c) => c.id === sent && c.state === "done");
      },
    );
  };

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
  const waiting = unsure?.[0];
  const share =
    waiting && "coins" in waiting.what
      ? waiting.what.coins
      : evenShare(left.coins ?? {}, chosen.length);
  return (
    <form
      className="space-y-3 rounded-md border border-ink-700 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const gifts =
          unsure ??
          (split
            ? chosen.map(({ id }) => ({ to: id, what: { coins: share } }))
            : amount && picked
              ? [{ to: picked, what: amount }]
              : []);
        if (!gifts.length) return;
        // One claim each, so each can be undone. If one fails the ones
        // before it stand, and those people are ticked off here.
        for (const [i, gift] of gifts.entries()) {
          if (!(await give(gift))) {
            const unread = useStashStore.getState().error !== null;
            setUnsure(unread ? gifts.slice(i) : null);
            return;
          }
          if (split) setSharers((ids) => ids.filter((id) => id !== gift.to));
        }
        onClose();
      }}
    >
      {left.coins && people.length > 1 && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={split}
            disabled={held}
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
                  disabled={held}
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
              disabled={held}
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
                    disabled={held}
                    onChange={(v) => setCoins((c) => ({ ...c, [unit]: v }))}
                  />
                ))
            ) : (
              <Amount
                label="Quantity"
                of={entry.publicName}
                most={left.qty ?? 0}
                value={qty}
                disabled={held}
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
      {waiting && (
        <p className="text-xs text-ember-200">
          The answer got lost, so{" "}
          {people.find((p) => p.id === waiting.to)?.name ?? "the character"} may
          or may not have {amountText(waiting.what)}. Try again: it won’t be
          given twice.
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={
            locked ||
            (!unsure &&
              (split ? !hasLeft({ coins: share }) : !amount || !picked))
          }
        >
          {unsure ? "Try again" : split ? "Split" : "Give"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
