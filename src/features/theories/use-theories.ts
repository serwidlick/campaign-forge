import { useCallback, useSyncExternalStore } from "react";

import type { TheoryBoard, TheorySnapshot } from "@/lib/theories/board.js";

/** The board on this device as it is now; null without one. */
export function useTheories(
  theories: TheoryBoard | null | undefined,
): TheorySnapshot | null {
  const snapshot = () => (theories?.snapshot.on ? theories.snapshot : null);
  return useSyncExternalStore(
    useCallback(
      (onChange) => theories?.onChange(onChange) ?? (() => {}),
      [theories],
    ),
    snapshot,
    // The tests render to a string.
    snapshot,
  );
}
