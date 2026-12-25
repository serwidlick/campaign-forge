import { create } from "zustand";

import type { StashView } from "@/lib/stash-types";
import { errorMessage, stash } from "@/lib/tauri";

interface StashState {
  /** The GM's party stash as last read. The file stays the source of truth. */
  view: StashView | null;
  error: string | null;
  load: () => Promise<void>;
  /** The answer to a change, which is newer than any read before it. */
  show: (view: StashView) => void;
  clear: () => void;
}

export const useStashStore = create<StashState>((set) => {
  // Reads can finish out of order; only the last one started counts.
  let latest = 0;
  return {
    view: null,
    error: null,
    async load() {
      const read = ++latest;
      try {
        const view = await stash.read();
        if (read === latest) set({ view, error: null });
      } catch (err) {
        if (read === latest) set({ error: errorMessage(err) });
      }
    },
    show(view) {
      latest += 1;
      set({ view, error: null });
    },
    clear() {
      latest += 1;
      set({ view: null, error: null });
    },
  };
});
