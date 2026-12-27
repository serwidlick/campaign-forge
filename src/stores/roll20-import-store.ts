/**
 * State of a Roll20 import: the chosen export, what it holds, what to bring
 * in, and how far the write has got. Kept in a store so the import survives
 * the GM looking at another panel while a large export is copied.
 */
import { create } from "zustand";

import { errorMessage, storage } from "@/lib/tauri";
import type {
  Roll20Options,
  Roll20Preview,
  Roll20Progress,
  Roll20Report,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

export type Roll20Stage = "idle" | "reading" | "ready" | "importing" | "done";

/** Cards are mostly playing cards and safety cards; off until asked for. */
const DEFAULT_OPTIONS: Roll20Options = {
  handouts: true,
  characters: true,
  maps: true,
  cards: false,
};

interface Roll20ImportState {
  stage: Roll20Stage;
  /** Path of the chosen ZIP on this computer. */
  source: string | null;
  preview: Roll20Preview | null;
  options: Roll20Options;
  progress: Roll20Progress | null;
  report: Roll20Report | null;
  error: string | null;
  load: (path: string) => Promise<void>;
  setOptions: (patch: Partial<Roll20Options>) => void;
  run: () => Promise<void>;
  reset: () => void;
  clearError: () => void;
}

const EMPTY = {
  stage: "idle" as Roll20Stage,
  source: null,
  preview: null,
  options: DEFAULT_OPTIONS,
  progress: null,
  report: null,
  error: null,
};

export const useRoll20ImportStore = create<Roll20ImportState>((set, get) => ({
  ...EMPTY,

  async load(path) {
    if (get().stage === "importing") return;
    set({ ...EMPTY, stage: "reading" });
    try {
      const preview = await storage.previewRoll20(path);
      set({ stage: "ready", source: path, preview });
    } catch (err) {
      set({ ...EMPTY, error: errorMessage(err) });
    }
  },

  setOptions(patch) {
    set({ options: { ...get().options, ...patch } });
  },

  async run() {
    const { source, options, stage } = get();
    if (!source || stage !== "ready") return;
    set({ stage: "importing", progress: null, error: null });
    try {
      const report = await storage.importRoll20(source, options, (progress) =>
        set({ progress }),
      );
      set({ stage: "done", report });
    } catch (err) {
      // Whatever was written stays; the list shows it after the refresh.
      set({ stage: "ready", error: errorMessage(err) });
    }
    await useCampaignStore.getState().refreshElements();
  },

  reset() {
    if (get().stage !== "importing") set(EMPTY);
  },

  clearError() {
    set({ error: null });
  },
}));
