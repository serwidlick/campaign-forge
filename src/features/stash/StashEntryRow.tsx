import { useState } from "react";

import { Button } from "@/components/Button";
import { amountText, coinsText, hasLeft } from "@/lib/party-stash.js";
import type { StashChange, StashEntry, StashView } from "@/lib/stash-types";
import { useCampaignStore } from "@/stores/campaign-store";

import { StashEntryForm } from "./StashEntryForm";
import { StashGive } from "./StashGive";
import type { RunChange } from "./StashEditor";
import { changesTo, draftOf, gmName, shownFields } from "./stash-model";

/** One entry as the GM sees it, with what can be done to it. */
export function StashEntryRow({
  entry,
  view,
  generic,
  locked,
  run,
  edit,
}: {
  entry: StashEntry;
  view: StashView;
  generic: boolean;
  locked: boolean;
  run: RunChange;
  edit: (change: StashChange) => Promise<boolean>;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const [mode, setMode] = useState<"edit" | "give" | "delete" | null>(null);
  // The entry as it was when the form opened: an edit made elsewhere since
  // is a conflict, not something to overwrite.
  const [opened, setOpened] = useState(entry);
  const offered = entry.state === "offered";
  const name = gmName(entry, elements);
  const left = { qty: entry.remainingQty, coins: entry.remainingCoins };
  const all = amountText({ qty: entry.qty, coins: entry.coins });
  const rest = entry.coins
    ? coinsText(entry.remainingCoins ?? {}) || "none"
    : String(entry.remainingQty ?? 0);
  const claimed = view.claims.some(
    (c) =>
      c.entry === entry.id && c.state !== "returned" && c.state !== "refused",
  );
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium text-ink-100">{name}</span>
        <span className="text-xs text-ink-400">
          {rest === all ? all : `${rest} left of ${all}`}
          {entry.weight && ` · weight ${entry.weight}`}
        </span>
        <span
          className={`ml-auto text-xs ${offered ? "text-ember-300" : "text-ink-500"}`}
        >
          {offered ? "Offered" : "Prepared"}
        </span>
      </div>
      {name !== entry.publicName && (
        <p className="text-xs text-ink-400">Players see: {entry.publicName}</p>
      )}
      {entry.notes && (
        <p className="whitespace-pre-wrap text-ink-300">{entry.notes}</p>
      )}
      {entry.gmNotes && (
        <p className="whitespace-pre-wrap text-xs text-ink-400">
          Your notes: {entry.gmNotes}
        </p>
      )}
      {entry.problem && <p className="text-red-300">{entry.problem}</p>}
      {mode === "edit" ? (
        <StashEntryForm
          start={draftOf(opened)}
          units={view.units}
          locked={locked}
          submit="Save"
          onCancel={() => setMode(null)}
          onSave={async (fields) => {
            const changes = changesTo(opened, fields);
            if (
              !changes ||
              (await edit({ kind: "update", id: entry.id, ...changes }))
            )
              setMode(null);
          }}
        />
      ) : mode === "give" ? (
        <StashGive
          entry={entry}
          campaignId={view.campaignId}
          generic={generic}
          locked={locked}
          run={run}
          onClose={() => setMode(null)}
        />
      ) : mode === "delete" ? (
        <div className="space-y-2 rounded-md border border-ink-700 p-3">
          <p>
            Delete this entry{claimed && " and the record of who took it"}?
            {claimed &&
              " What is on a character’s sheet stays there, and can’t be undone from here any more."}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="danger"
              disabled={locked}
              onClick={() =>
                void edit({
                  kind: "remove",
                  id: entry.id,
                  expected: shownFields(opened),
                })
              }
            >
              Delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(null)}>
              Keep
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          <Button
            size="sm"
            variant={offered ? "ghost" : "primary"}
            disabled={locked}
            onClick={() =>
              void edit({
                kind: "update",
                id: entry.id,
                expected: { state: entry.state },
                fields: { state: offered ? "prepared" : "offered" },
              })
            }
          >
            {offered ? "Withdraw" : "Offer"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={locked || !hasLeft(left)}
            onClick={() => setMode("give")}
          >
            Give to…
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={locked}
            onClick={() => {
              setOpened(entry);
              setMode("edit");
            }}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabled={locked}
            onClick={() => {
              setOpened(entry);
              setMode("delete");
            }}
          >
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}
