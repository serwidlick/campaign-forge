import { useEffect } from "react";

import { useTableStore } from "@/stores/table-store";

const STATUS_POLL_MS = 3000;

/** Keeps the hosted table's status fresh while a view shows it: who is
 * there, and the addresses, which change when the host changes network. */
export function useFreshHostStatus() {
  const active = useTableStore((s) => !!s.hosting);
  const refreshHost = useTableStore((s) => s.refreshHost);
  useEffect(() => {
    if (!active) return;
    void refreshHost();
    const id = setInterval(() => void refreshHost(), STATUS_POLL_MS);
    return () => clearInterval(id);
  }, [active, refreshHost]);
}
