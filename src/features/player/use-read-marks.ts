import { useCallback, useSyncExternalStore } from "react";

import type { ReadMarks } from "@/lib/read-marks.js";

/** The page IDs this device has opened, or null while marks are hidden. */
export function useReadMarks(
  marks: ReadMarks | undefined,
): ReadonlySet<string> | null {
  const subscribe = useCallback(
    (onChange: () => void) => marks?.onChange(onChange) ?? (() => {}),
    [marks],
  );
  const read = () => marks?.read ?? null;
  return useSyncExternalStore(subscribe, read, read);
}
