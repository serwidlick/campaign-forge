import { Button } from "@/components/Button";
import { useState } from "react";

import type { StashClaim, StashSettlement, StashView } from "@/lib/stash-types";
import { stash as stashApi } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";

import type { RunChange } from "./StashEditor";
import { claimText, claimsOf, gmName } from "./stash-model";

/** Requests to answer, interrupted claims, and who took what. */
export function StashClaims({
  view,
  generic,
  locked,
  run,
}: {
  view: StashView;
  generic: boolean;
  locked: boolean;
  run: RunChange;
}) {
  const { asked, interrupted, done } = claimsOf(view);
  const list = (claims: StashClaim[]) => (
    <ul className="divide-y divide-ink-800">
      {claims.map((claim) => (
        <ClaimRow
          key={claim.id}
          claim={claim}
          view={view}
          locked={locked}
          settle={(action) =>
            run(
              () => stashApi.settle(view.campaignId, claim.id, action),
              claim.character !== null,
            )
          }
        />
      ))}
    </ul>
  );
  return (
    <>
      {asked.length > 0 && (
        <section aria-label="Requests" className="space-y-1">
          <h4 className="font-semibold text-ink-100">Waiting for you</h4>
          {list(asked)}
        </section>
      )}
      {interrupted.length > 0 && (
        <section aria-label="Interrupted claims" className="space-y-1">
          <h4 className="font-semibold text-ember-200">Interrupted</h4>
          <p className="text-xs text-ink-400">
            The app stopped while it moved these, and the sheet has changed
            since. Look at the sheet, then say whether it is there.
          </p>
          {list(interrupted)}
        </section>
      )}
      {done.length > 0 && (
        <section aria-label="Claimed" className="space-y-1">
          <h4 className="font-semibold text-ink-100">
            {generic ? "Held" : "Claimed"}
          </h4>
          {list(done)}
        </section>
      )}
    </>
  );
}

function ClaimRow({
  claim,
  view,
  locked,
  settle,
}: {
  claim: StashClaim;
  view: StashView;
  locked: boolean;
  settle: (action: StashSettlement) => Promise<boolean>;
}) {
  const elements = useCampaignStore((s) => s.elements);
  const select = useCampaignStore((s) => s.select);
  const [failed, setFailed] = useState(false);
  const entry = view.entries.find((e) => e.id === claim.entry);
  const character = elements.find((e) => e.id === claim.character);
  const act = (
    label: string,
    action: StashSettlement,
    variant: "primary" | "ghost" = "ghost",
  ) => (
    <Button
      size="sm"
      variant={variant}
      disabled={locked}
      onClick={async () => {
        const settled = await settle(action);
        if (action === "undo") setFailed(!settled);
      }}
    >
      {label}
    </Button>
  );
  return (
    <li className="space-y-1 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="text-ink-100">
            {entry ? gmName(entry, elements) : "A deleted entry"}
          </span>{" "}
          <span className="text-ink-400">
            {claimText(claim, character?.name ?? null)}
          </span>
        </span>
        {claim.state === "asked" ? (
          <>
            {act("Approve", "approve", "primary")}
            {act("Refuse", "refuse")}
          </>
        ) : claim.state === "done" ? (
          act("Undo", "undo")
        ) : (
          <>
            {act("Finish", "finish")}
            {act("Put back", "putBack")}
          </>
        )}
      </div>
      {claim.onSheet !== undefined && (
        <p className="text-xs text-ink-400">
          {claim.onSheet
            ? "The item is on the sheet now."
            : "The item is not on the sheet now."}
        </p>
      )}
      {(claim.state === "writing" || claim.state === "returning") && (
        <p className="text-xs text-ink-400">
          Finish: the character{" "}
          {claim.state === "writing" ? "has it" : "no longer has it"}. Put back:
          it returns to the stash. Neither changes the sheet.
        </p>
      )}
      {failed && claim.state === "done" && (
        <div className="space-y-1 text-xs text-ink-400">
          <p>
            If the sheet has changed since, fix it by hand, then return this to
            the stash without touching the sheet.
          </p>
          <div className="flex flex-wrap gap-1">
            {character && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void select(character.id)}
              >
                Open {character.name}
              </Button>
            )}
            {act("Return to stash only", "returnOnly")}
          </div>
        </div>
      )}
    </li>
  );
}
