import { useEffect, useState } from "react";

import { errorMessage, storage } from "@/lib/tauri";
import type { ElementSummary } from "@/lib/types";

/**
 * One page's full body, read again whenever its entry in the element list is
 * replaced. A failed read keeps the last good body. Mount once per page, with
 * the page's id as the key: replies that arrive after that are dropped.
 */
export function usePageBody(summary: ElementSummary) {
  const [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    storage
      .readElement(summary.id)
      .then((page) => {
        if (page.id !== summary.id)
          throw new Error("The requested page changed. Try again.");
        if (!current) return;
        setBody(page.body);
        setError(null);
      })
      .catch((e: unknown) => {
        if (current) setError(errorMessage(e));
      });
    return () => {
      current = false;
    };
  }, [summary, attempt]);

  return { body, error, retry: () => setAttempt((n) => n + 1) };
}
