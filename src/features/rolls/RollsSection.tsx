import { Dices } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/Button";
import { useTableStore } from "@/stores/table-store";

import { RollDialog } from "./RollDialog";
import { RollRequests } from "./RollRequests";

/** Rolls in the Table panel: asking, and what has come back. Not there
 *  with a host older than roll requests. */
export function RollsSection() {
  const open = useTableStore((s) => s.hostRolls?.length ?? null);
  const [asking, setAsking] = useState(false);
  if (open === null) return null;
  return (
    <section>
      <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
        <Dices size={12} className="mr-1 inline" />
        Rolls
      </h3>
      {open === 0 && (
        <p className="mb-2 text-sm text-ink-500">
          Ask players for a roll, and the results come back here. For
          initiative, open the encounter.
        </p>
      )}
      <div className="mb-3">
        <Button variant="ghost" onClick={() => setAsking(true)}>
          <Dices size={16} /> Ask for a roll
        </Button>
      </div>
      <RollRequests />
      {asking && <RollDialog close={() => setAsking(false)} />}
    </section>
  );
}
