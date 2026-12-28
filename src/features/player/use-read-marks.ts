import { useCallback, useSyncExternalStore } from "react";

import type { ReadMarks } from "@/lib/read-marks.js";

/** The page IDs this device has opened, and those that changed since; null
 *  while marks are hidden. */
export function useReadMarks(marks: ReadMarks | undefined): {
  read: ReadonlySet<string> | null;
  updated: ReadonlySet<string> | null;
} {
  const subscribe = useCallback(
    (onChange: () => void) => marks?.onChange(onChange) ?? (() => {}),
    [marks],
  );
  const read = () => marks?.read ?? null;
  const updated = () => marks?.updated ?? null;
  return {
    read: useSyncExternalStore(subscribe, read, read),
    updated: useSyncExternalStore(subscribe, updated, updated),
  };
}
