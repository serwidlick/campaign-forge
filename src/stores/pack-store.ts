/**
 * Adventure packs being made or imported. Lives outside the panels so a
 * review survives the GM clicking around the campaign. The pack itself stays
 * in Rust; this holds its token and the GM's choices, and drops both with
 * the campaign.
 */
import { create } from "zustand";

import {
  NO_CHOICES,
  NO_SELECTION,
  mustCopy,
} from "@/features/packs/pack-contents";
import { adventurePack, errorMessage, sceneCommand } from "@/lib/tauri";
import type {
  ImportProgress,
  PackChoices,
  PackDetails,
  PackExportReview,
  PackImportReview,
  PackReport,
  PackRow,
  PackSelection,
  PastPack,
} from "@/lib/types";

import { flushCampaignSaves, useCampaignStore } from "./campaign-store";

export type ExportStep = "contents" | "clean" | "details" | "review" | "saved";
export type PackWork = "building" | "saving" | "opening" | "importing";
export type PackSide = "export" | "import";
export const SIDE: Record<PackWork, PackSide> = {
  building: "export",
  saving: "export",
  opening: "import",
  importing: "import",
};

const NO_DETAILS: PackDetails = {
  title: "",
  author: "",
  terms: "",
  description: "",
  contentNotes: [],
};

interface PackState {
  /** Counts how often an export was asked for, so the screen can open it. */
  begun: number;
  /** The task that is running, for either panel. */
  work: PackWork | null;
  progress: ImportProgress | null;
  error: string | null;

  step: ExportStep;
  selection: PackSelection;
  rows: PackRow[] | null;
  /** Every scene, to add one that no playlist links. */
  scenes: { id: string; name: string }[];
  details: PackDetails;
  past: PastPack[];
  /** The pack this is the next release of. */
  packId: string | null;
  exported: PackExportReview | null;
  savedAs: string | null;

  imported: PackImportReview | null;
  choices: PackChoices;
  report: PackReport | null;

  begin: (roots: string[]) => void;
  select: (selection: PackSelection) => Promise<void>;
  describe: (details: PackDetails) => void;
  /** Continue a pack made before, or null for a new one. */
  continuePack: (past: PastPack | null) => Promise<void>;
  goTo: (step: ExportStep) => void;
  review: () => Promise<void>;
  save: (rights: boolean) => Promise<void>;

  pick: () => Promise<void>;
  choose: (choices: PackChoices) => void;
  run: () => Promise<void>;

  cancel: () => void;
  /** Puts the opened pack or the last report away. */
  startOver: () => void;
  reset: () => void;
  clearError: () => void;
}

const EXPORT = {
  step: "contents" as ExportStep,
  selection: NO_SELECTION,
  rows: null,
  scenes: [],
  details: NO_DETAILS,
  past: [],
  packId: null,
  exported: null,
  savedAs: null,
};
const IMPORT = { imported: null, choices: NO_CHOICES, report: null };

let job: AbortController | null = null;
let listing = 0;

export const usePackStore = create<PackState>((set, get) => {
  /** Runs one task. A reset or another campaign retires it, so a late
   * answer is dropped. */
  async function task(
    work: PackWork,
    act: (
      signal: AbortSignal,
      onProgress: (progress: ImportProgress) => void,
      current: () => boolean,
    ) => Promise<void>,
  ) {
    if (job) return;
    const mine = (job = new AbortController());
    const current = () => job === mine;
    set({ work, error: null, progress: null });
    try {
      if (!(await flushCampaignSaves()))
        throw new Error("Resolve unsaved changes first.");
      await act(
        mine.signal,
        (progress) => current() && set({ progress }),
        current,
      );
    } catch (error) {
      if (current() && !mine.signal.aborted)
        set({ error: errorMessage(error) });
    } finally {
      if (current()) {
        job = null;
        set({ work: null, progress: null });
      }
    }
  }

  const forget = (token?: string) => {
    if (token) void adventurePack.discard(token).catch(() => {});
  };
  /** Drops one side and stops its task. The other side carries on. */
  const drop = (side: PackSide) => {
    const { work, exported, imported } = get();
    if (work && SIDE[work] === side) {
      job?.abort();
      job = null;
      set({ work: null, progress: null });
    }
    if (side === "export") listing++;
    forget((side === "export" ? exported : imported)?.token);
    set({ error: null, ...(side === "export" ? EXPORT : IMPORT) });
  };

  async function list() {
    const mine = ++listing;
    try {
      const rows = await adventurePack.contents(get().selection);
      if (mine === listing) set({ rows });
    } catch (error) {
      if (mine === listing) set({ error: errorMessage(error) });
    }
  }

  return {
    begun: 0,
    work: null,
    progress: null,
    error: null,
    ...EXPORT,
    ...IMPORT,

    begin(roots) {
      drop("export");
      set((s) => ({
        begun: s.begun + 1,
        selection: { ...NO_SELECTION, roots },
      }));
      void list();
      const { begun } = get();
      void adventurePack
        .past()
        .then((past) => get().begun === begun && set({ past }))
        .catch(() => {});
      void sceneCommand<{ scenes: { id: string; name: string }[] }>({
        action: "list",
        layoutsOnly: true,
        campaignId: useCampaignStore.getState().campaign?.id,
      })
        .then(({ scenes }) => get().begun === begun && set({ scenes }))
        .catch(() => {});
    },

    async select(selection) {
      // What was reviewed is no longer what is ticked.
      forget(get().exported?.token);
      set({ selection, exported: null });
      await list();
    },

    describe(details) {
      forget(get().exported?.token);
      set({ details, exported: null });
    },

    async continuePack(past) {
      set({
        packId: past?.packId ?? null,
        details: past?.details ?? get().details,
      });
      await get().select(past?.selection ?? get().selection);
    },

    goTo(step) {
      if (!job) set({ step, error: null });
    },

    async review() {
      await task("building", async (signal, onProgress, current) => {
        const { selection, details, packId } = get();
        const exported = await adventurePack.review(
          selection,
          details,
          packId,
          signal,
          onProgress,
        );
        if (current()) set({ exported, step: "review" });
        else forget(exported.token);
      });
    },

    async save(rights) {
      const { exported } = get();
      if (!exported) return;
      await task("saving", async (signal, onProgress, current) => {
        const savedAs = await adventurePack.save(
          exported.token,
          exported.fileName,
          rights,
          signal,
          onProgress,
        );
        if (current() && savedAs !== null)
          set({ savedAs, exported: null, step: "saved" });
      });
    },

    async pick() {
      if (job) return;
      drop("import");
      await task("opening", async (signal, onProgress, current) => {
        const imported = await adventurePack.pick(signal, onProgress);
        if (!imported) return;
        if (!current()) return forget(imported.token);
        set({
          imported,
          choices: { ...NO_CHOICES, copy: mustCopy(imported) },
        });
      });
    },

    choose(choices) {
      if (!job) set({ choices });
    },

    async run() {
      const { imported, choices } = get();
      if (!imported) return;
      await task("importing", async (signal, onProgress, current) => {
        const report = await adventurePack.run(
          imported.token,
          choices,
          signal,
          onProgress,
        );
        if (!current()) return;
        set({ ...IMPORT, report });
        // A pack being put together may name pages that just changed.
        if (get().rows) void list();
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

    startOver() {
      drop("import");
    },

    reset() {
      drop("export");
      drop("import");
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
    usePackStore.getState().reset();
});
