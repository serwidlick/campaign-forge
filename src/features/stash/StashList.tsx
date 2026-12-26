import { Minus, Plus } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/Button";
import {
  amountText,
  chosenAmount,
  hasLeft,
  leftText,
  openClaims,
  outcomeText,
} from "@/lib/party-stash.js";
import type {
  Coins,
  OwnClaim,
  SharedStash,
  SharedStashEntry,
} from "@/lib/stash-types";

import { FIELD } from "./styles";

export interface StashActions {
  /** The entry a request is running for. */
  busy: string | null;
  /** Why the last request for an entry failed. How one went otherwise shows
   *  on the entry itself, with the next live update. */
  failed: ReadonlyMap<string, string>;
  take: (
    entry: SharedStashEntry,
    character: string | null,
    amount: { qty: number } | { coins: Coins } | null,
  ) => Promise<boolean>;
  giveBack: (entry: SharedStashEntry, claim: OwnClaim) => void;
}

/**
 * The party stash as a player sees it. Without `actions` nothing can be
 * taken: that is the GM looking at what a player gets.
 */
export function StashList({
  stash,
  characters,
  paired,
  actions,
  onOpen,
}: {
  stash: SharedStash;
  /** The player's own, by the name on their page. */
  characters: { id: string; name: string }[];
  paired: boolean;
  actions?: StashActions;
  onOpen?: (id: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const own = stash.held ? [] : characters;
  const character = own.find((c) => c.id === picked)?.id ?? own[0]?.id ?? null;
  const may = stash.held ? paired : character !== null;
  return (
    <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
      {!may ? (
        <p className="text-ink-400">
          {stash.held
            ? "Ask the GM to pair this device with you to take things."
            : "Ask the GM to assign you a character to take things."}
        </p>
      ) : (
        stash.approval && (
          <p className="text-ink-400">The GM decides who gets what.</p>
        )
      )}
      {own.length > 1 && (
        <label className="flex items-center gap-2 text-ink-400">
          For
          <select
            value={character ?? ""}
            onChange={(e) => setPicked(e.target.value)}
            className={FIELD}
          >
            {own.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {stash.entries.length === 0 && (
        <p className="text-ink-500">Nothing here yet.</p>
      )}
      <ul className="divide-y divide-ink-800">
        {stash.entries.map((entry) => (
          <Entry
            key={entry.id}
            entry={entry}
            stash={stash}
            character={character}
            may={may}
            actions={actions}
            onOpen={onOpen}
          />
        ))}
      </ul>
    </div>
  );
}

function Entry({
  entry,
  stash,
  character,
  may,
  actions,
  onOpen,
}: {
  entry: SharedStashEntry;
  stash: SharedStash;
  character: string | null;
  may: boolean;
  actions?: StashActions;
  onOpen?: (id: string) => void;
}) {
  const [qty, setQty] = useState<string | null>(null);
  const [coins, setCoins] = useState<Record<string, string>>({});
  const busy = !actions || actions.busy !== null;
  const claiming = actions?.busy === entry.id;
  const failed = actions?.failed.get(entry.id);
  return (
    <li className="space-y-2 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium text-ink-100">{entry.name}</span>
        <span className="shrink-0 text-xs text-ink-400">{leftText(entry)}</span>
      </div>
      {entry.weight && (
        <p className="text-xs text-ink-500">Weight {entry.weight}</p>
      )}
      {entry.notes && (
        <p className="whitespace-pre-wrap text-ink-300">{entry.notes}</p>
      )}
      {!!entry.claimedBy?.length && (
        <p className="text-xs text-ink-400">
          {stash.held ? "Held by" : "Claimed by"} {entry.claimedBy.join(", ")}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {may && hasLeft(entry) && (
          <>
            {entry.coins
              ? Object.entries(entry.coins)
                  .filter(([, most]) => most > 0)
                  .map(([unit, most]) => (
                    <Amount
                      key={unit}
                      label={unit}
                      of={entry.name}
                      most={most}
                      value={coins[unit] ?? "0"}
                      disabled={busy}
                      onChange={(v) => setCoins((c) => ({ ...c, [unit]: v }))}
                    />
                  ))
              : (entry.qty ?? 0) > 1 && (
                  <Amount
                    label="Take"
                    of={entry.name}
                    most={entry.qty ?? 0}
                    value={qty ?? String(entry.qty)}
                    disabled={busy}
                    onChange={setQty}
                  />
                )}
            <Button
              size="sm"
              disabled={busy}
              onClick={async () => {
                const taken = await actions?.take(
                  entry,
                  character,
                  chosenAmount(entry, entry.coins ? coins : (qty ?? entry.qty)),
                );
                if (!taken) return;
                setQty(null);
                setCoins({});
              }}
            >
              {claiming
                ? "Claiming…"
                : stash.approval
                  ? "Ask for it"
                  : "Take it"}
            </Button>
          </>
        )}
        {entry.item && onOpen && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onOpen(entry.item!)}
            aria-label={`Open the page of ${entry.name}`}
          >
            Open page
          </Button>
        )}
      </div>
      {openClaims(entry).map((claim) => (
        <div
          key={claim.id}
          className="flex items-center justify-between gap-3 text-ember-300"
        >
          <span>
            {outcomeText(claim.state)}: {amountText(claim)}
          </span>
          {(claim.state === "done" || claim.state === "asked") && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => actions?.giveBack(entry, claim)}
            >
              {claim.state === "asked" ? "Never mind" : "Put back"}
            </Button>
          )}
        </div>
      ))}
      {failed && (
        <p role="alert" className="text-red-300">
          {failed}
        </p>
      )}
    </li>
  );
}

/** A number with buttons beside it, so a remote or a thumb can set it. */
export function Amount({
  label,
  of,
  most,
  value,
  disabled,
  onChange,
}: {
  label: string;
  of: string;
  most: number;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const now = Math.max(0, Math.min(most, Math.floor(Number(value)) || 0));
  const step = (by: number) => onChange(String(now + by));
  return (
    <div>
      <label htmlFor={id} className="block text-[11px] text-ink-400">
        {label}
      </label>
      <div className="mt-1 flex items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || now <= 0}
          aria-label={`Less ${label} of ${of}`}
          onClick={() => step(-1)}
        >
          <Minus size={13} />
        </Button>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={0}
          max={most}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className={`w-20 ${FIELD}`}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled || now >= most}
          aria-label={`More ${label} of ${of}`}
          onClick={() => step(1)}
        >
          <Plus size={13} />
        </Button>
      </div>
    </div>
  );
}
