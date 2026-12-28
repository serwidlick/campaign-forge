/**
 * State of the vault import. Lives outside the panel so a review survives
 * the GM clicking around the campaign. The scan itself stays in Rust; this
 * holds its token and the GM's choices, and drops both with the campaign.
 */
import { create } from "zustand";

import {
  NO_DECISIONS,
  pagesByName,
  toChoices,
  type Decisions,
} from "@/features/import/import-review";
import { errorMessage, vaultImport } from "@/lib/tauri";
import type {
  ImportProgress,
  ImportReport,
  VaultReview,
  VaultScan,
} from "@/lib/types";

import { flushCampaignSaves, useCampaignStore } from "./campaign-store";

export type VaultStage =
  /** `vault` asks whether this is a vault imported before. */
  "idle" | "scanning" | "vault" | "comparing" | "review" | "importing" | "done";

interface VaultImportState {
  stage: VaultStage;
  error: string | null;
  progress: ImportProgress | null;
  scan: VaultScan | null;
  /** The import being continued, once the GM confirms it. */
  earlier: string | null;
  review: VaultReview | null;
  decisions: Decisions;
  report: ImportReport | null;

  choose: () => Promise<void>;
  /** Compare with an earlier import, or null for a vault that is new here. */
  compare: (earlier: string | null) => Promise<void>;
  decide: (change: (now: Decisions) => Decisions) => void;
  run: () => Promise<void>;
  cancel: () => void;
  reset: () => void;
  showReport: (id: string) => Promise<void>;
  clearError: () => void;
}

const EMPTY = {
  stage: "idle" as VaultStage,
  error: null,
  progress: null,
  scan: null,
  earlier: null,
  review: null,
  decisions: NO_DECISIONS,
  report: null,
};

let job: AbortController | null = null;

export const isWorking = (stage: VaultStage) =>
  stage === "scanning" || stage === "comparing" || stage === "importing";

export const useVaultImportStore = create<VaultImportState>((set, get) => {
  /**
   * Runs one task. A reset or another campaign retires it, so a late answer
   * is dropped. Failure and Cancel both go back to `back`.
   */
  async function task(
    stage: VaultStage,
    back: VaultStage,
    work: (
      signal: AbortSignal,
      onProgress: (progress: ImportProgress) => void,
      current: () => boolean,
    ) => Promise<void>,
  ) {
    if (job) return;
    const mine = (job = new AbortController());
    const current = () => job === mine;
    set({ stage, error: null, progress: null });
    try {
      await work(
        mine.signal,
        (progress) => current() && set({ progress }),
        current,
      );
    } catch (error) {
      if (current())
        set({
          stage: back,
          error: mine.signal.aborted ? null : errorMessage(error),
        });
    } finally {
      if (current()) {
        job = null;
        set({ progress: null });
      }
    }
  }

  return {
    ...EMPTY,

    async choose() {
      if (job) return;
      get().reset();
      let scan: VaultScan | null = null;
      await task("scanning", "idle", async (signal, onProgress, current) => {
        const found = await vaultImport.pick(signal, onProgress);
        if (!current()) {
          if (found) void vaultImport.discard(found.token).catch(() => {});
          return;
        }
        scan = found;
        set({ scan, stage: found ? "vault" : "idle" });
      });
      // Nothing to ask when no folder of this name was imported before.
      if (scan && (scan as VaultScan).earlier.length === 0)
        await get().compare(null);
    },

    async compare(earlier) {
      const { scan, review } = get();
      if (!scan) return;
      const back = review ? "review" : scan.earlier.length ? "vault" : "idle";
      await task("comparing", back, async (signal, onProgress, current) => {
        // Compare with what the GM has typed, not what was last saved.
        if (!(await flushCampaignSaves()))
          throw new Error("Resolve unsaved changes first.");
        const found = await vaultImport.review(
          scan.token,
          earlier,
          signal,
          onProgress,
        );
        if (!current()) return;
        set({ review: found, earlier, stage: "review" });
      });
    },

    decide(change) {
      set((s) => ({ decisions: change(s.decisions) }));
    },

    async run() {
      const { scan, review, decisions } = get();
      if (!scan || !review) return;
      await task("importing", "review", async (signal, onProgress, current) => {
        if (!(await flushCampaignSaves()))
          throw new Error("Resolve unsaved changes first.");
        const report = await vaultImport.run(
          scan.token,
          toChoices(
            review,
            decisions,
            pagesByName(useCampaignStore.getState().elements),
          ),
          signal,
          onProgress,
        );
        if (!current()) return;
        set({ ...EMPTY, report, stage: "done" });
        // The import is saved by now, whatever happens to this refresh.
        await useCampaignStore
          .getState()
          .applyDiskChanges({
            elementIds: [...report.created, ...report.updated],
            listChanged: true,
            campaignChanged: false,
          })
          .catch((error: unknown) => {
            useCampaignStore.getState().setError(errorMessage(error));
          });
      });
    },

    cancel() {
      job?.abort();
    },

    reset() {
      const { scan } = get();
      job?.abort();
      job = null;
      set(EMPTY);
      if (scan) void vaultImport.discard(scan.token).catch(() => {});
    },

    async showReport(id) {
      if (job) return;
      try {
        const report = await vaultImport.report(id);
        if (job) return;
        get().reset();
        set({ report, stage: "done" });
      } catch (error) {
        set({ error: errorMessage(error) });
      }
    },

    clearError() {
      set({ error: null });
    },
  };
});

useCampaignStore.subscribe((next, previous) => {
  if (
    next.campaign?.id !== previous.campaign?.id ||
    next.campaign?.path !== previous.campaign?.path
  )
    useVaultImportStore.getState().reset();
});
