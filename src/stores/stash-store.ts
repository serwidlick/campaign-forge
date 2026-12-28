import { create } from "zustand";

import type { StashView } from "@/lib/stash-types";
import { errorMessage, stash } from "@/lib/tauri";

interface StashState {
  /** The GM's party stash as last read. The file stays the source of truth. */
  view: StashView | null;
  error: string | null;
  /** Resolves once `view` or `error` is at least as new as this read. */
  load: () => Promise<void>;
  /** The answer to a change, which is newer than any read before it. */
  show: (view: StashView) => void;
  clear: () => void;
}

export const useStashStore = create<StashState>((set) => {
  // Reads can finish out of order; only the last one started counts.
  let latest = 0;
  let newest: Promise<void> = Promise.resolve();

  async function read() {
    const mine = ++latest;
    try {
      const view = await stash.read();
      if (mine === latest) set({ view, error: null });
    } catch (err) {
      if (mine === latest) set({ error: errorMessage(err) });
    }
  }
  return {
    view: null,
    error: null,
    async load() {
      let waited;
      newest = read();
      do await (waited = newest);
      while (waited !== newest);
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
