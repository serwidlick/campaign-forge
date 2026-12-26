import { useState } from "react";

import { errorMessage } from "@/lib/tauri";
import { useTableStore } from "@/stores/table-store";

/** Ends one pause, and says why when that fails. */
export function useResume(id: string) {
  const [error, setError] = useState<string | null>(null);
  const resumeTable = useTableStore((s) => s.resumeTable);
  async function resume() {
    setError(null);
    try {
      await resumeTable(id);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return { error, resume: () => void resume() };
}
