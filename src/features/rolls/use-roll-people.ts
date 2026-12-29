import { useCallback, useEffect, useState } from "react";

import { errorMessage, rolls } from "@/lib/tauri";
import type { RollCandidate } from "@/lib/types";
import { useTableRoster } from "@/stores/table-store";

/** Who can be asked, read again when somebody comes or goes, or on `reload`. */
export function useRollPeople() {
  const roster = useTableRoster();
  const here = roster.map((r) => `${r.key} ${r.name}`).join("\n");
  const [people, setPeople] = useState<RollCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const reload = useCallback(() => setReads((n) => n + 1), []);
  useEffect(() => {
    let stale = false;
    rolls.people().then(
      (next) => {
        if (stale) return;
        setPeople(next);
        setError(null);
      },
      (err) => {
        if (!stale) setError(errorMessage(err));
      },
    );
    return () => {
      stale = true;
    };
  }, [here, reads]);
  return { people, error, reload };
}
