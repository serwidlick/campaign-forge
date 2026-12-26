import { Button } from "@/components/Button";
import { useCampaignStore } from "@/stores/campaign-store";

import { closeWarning, useWarningDue } from "./status-warning";

/** Shown once a GM has set their first status, until they close it. */
export function StatusWarning() {
  const id = useCampaignStore((s) => s.campaign?.id);
  if (!useWarningDue(id) || !id) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100"
    >
      <span className="min-w-0 flex-1">
        Update every computer that hosts this campaign before you host again.
        Older versions can send quest status to players.
      </span>
      <Button size="sm" variant="ghost" onClick={() => closeWarning(id)}>
        Got it
      </Button>
    </div>
  );
}
