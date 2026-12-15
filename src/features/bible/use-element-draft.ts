import { useCallback, useEffect, useRef, useState } from "react";

import {
  registerEditorFlush,
  useCampaignStore,
  type ElementPatch,
} from "@/stores/campaign-store";

const AUTOSAVE_MS = 400;

/** One draft per mounted GM panel, keyed by element ID and reload revision.
 * Hand the latest patch to the campaign store synchronously on flush. The
 * store owns in-flight writes, base versions, failed edits and retries. */
export function useElementDraft<T>(
  id: string,
  initial: () => T,
  patch: (draft: T) => ElementPatch,
) {
  const saveElement = useCampaignStore((s) => s.saveElement);
  const [draft, setDraft] = useState(initial);
  const latest = useRef(draft);
  const pending = useRef<{
    patch: ElementPatch;
    timer?: ReturnType<typeof setTimeout>;
  } | null>(null);

  const flush = useCallback(() => {
    const edit = pending.current;
    if (!edit) return;
    clearTimeout(edit.timer);
    pending.current = null;
    void saveElement(id, edit.patch);
  }, [id, saveElement]);

  useEffect(() => {
    const unregister = registerEditorFlush(flush);
    return () => {
      unregister();
      flush();
    };
  }, [flush]);

  function update(
    change: (current: T) => T,
    timing: "debounced" | "immediate" | "manual" = "debounced",
  ) {
    // Multiple changes can arrive before React renders, including during a drag.
    const next = change(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setDraft(next);
    clearTimeout(pending.current?.timer);
    pending.current = { patch: patch(next) };
    if (timing === "immediate") flush();
    else if (timing === "debounced")
      pending.current.timer = setTimeout(flush, AUTOSAVE_MS);
  }

  return { draft, update, flush };
}
