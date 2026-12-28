import { create } from "zustand";

import {
  readPage,
  useImproviseStore,
} from "@/features/improvise/improvise-store";
import {
  defaultEntryName,
  entryOn,
  todayIso,
} from "@/features/journal/journal-model";
import { rulesOf } from "@/features/templates/rulesets";
import { errorMessage } from "@/lib/tauri";
import {
  insertBlock,
  useCampaignStore,
  type KeepAttempt,
} from "@/stores/campaign-store";

import {
  ask,
  linkBlock,
  oraclePage,
  prompt,
  rollPage,
  type Answer,
  type Source,
} from "./solo-model";
import {
  ORACLES,
  readSolo,
  withSolo,
  type Likelihood,
  type Oracle,
} from "./solo-setting";

const REMEMBERED = 10;
const RECENT_TABLES = 5;
/** How long a page that was just opened may take to show its editor. */
const EDITOR_WAIT_MS = 5000;
const EDITOR_POLL_MS = 25;

export interface SoloResult extends Omit<Answer, "came"> {
  key: number;
  came?: string;
  /** Absent for a kept NPC, which is not rolled here. */
  source?: Source;
  /** The page a kept NPC became. */
  page?: { id: string; name: string };
}

interface Copying {
  busy?: boolean;
  message?: string;
  /** Pages already written, so a retry never makes them twice. */
  done: Partial<Record<Oracle, string>>;
  attempts: Partial<Record<Oracle, KeepAttempt>>;
}

interface SoloState {
  open: boolean;
  question: string;
  likelihood: Likelihood;
  /** Oldest first. Memory only: closing the campaign drops them. */
  results: SoloResult[];
  /** The key of the result in view. */
  shown: number | null;
  /** Tables rolled most recently, newest first. */
  recent: string[];
  rolling: boolean;
  adding: boolean;
  starting: boolean;
  /** Why the last roll gave nothing. */
  problem?: string;
  /** What became of the last Add to entry. */
  notice?: string;
  copying: Copying;
  setOpen: (open: boolean) => void;
  setQuestion: (question: string) => void;
  setLikelihood: (likelihood: Likelihood) => void;
  show: (key: number) => void;
  roll: (source: Source) => Promise<void>;
  /** Adds the result in view to this entry, or to today's when null. */
  add: (entryId: string | null) => Promise<void>;
  /** Opens today's entry, writing it first if there is none. */
  startToday: () => Promise<string | null>;
  setEnabled: (enabled: boolean) => Promise<void>;
  chooseTable: (oracle: Oracle, id: string | null) => Promise<void>;
  copyStarters: () => Promise<void>;
}

/** The Markdown to insert or copy. A page renamed since keeps its new name. */
export function blockFor(result: SoloResult): string {
  const { page, block } = result;
  if (!page) return block;
  const { elements } = useCampaignStore.getState();
  return linkBlock(elements.find((e) => e.id === page.id) ?? page);
}

const EMPTY = {
  question: "",
  likelihood: "even" as Likelihood,
  results: [] as SoloResult[],
  shown: null,
  recent: [] as string[],
  rolling: false,
  adding: false,
  starting: false,
  problem: undefined,
  notice: undefined,
  copying: { done: {}, attempts: {} } as Copying,
};

export const useSoloStore = create<SoloState>((set, get) => {
  // Replies that belong to a closed campaign or an older press are dropped.
  let visit = 0;
  let press = 0;
  let keys = 0;
  let starting: Promise<string | null> | null = null;

  useCampaignStore.subscribe((next, previous) => {
    if (
      next.campaign?.id === previous.campaign?.id &&
      next.campaign?.path === previous.campaign?.path
    )
      return;
    visit++;
    press++;
    starting = null;
    set(EMPTY);
  });

  const push = (result: Omit<SoloResult, "key">) => {
    const key = ++keys;
    set((s) => ({
      results: [...s.results, { ...result, key }].slice(-REMEMBERED),
      shown: key,
      problem: undefined,
      notice: undefined,
    }));
  };

  // An NPC kept while playing solo can be added like any other result.
  useImproviseStore.subscribe((next, previous) => {
    if (next.npcs === previous.npcs) return;
    if (!readSolo(useCampaignStore.getState().campaign).enabled) return;
    for (const { key, kept } of next.npcs) {
      const before = previous.npcs.find((npc) => npc.key === key);
      if (kept && before && before.kept?.id !== kept.id)
        push({
          title: "Improvised NPC",
          text: linkBlock(kept),
          block: linkBlock(kept),
          page: kept,
        });
    }
  });

  const make = (source: Source): Promise<Answer> => {
    const { tables } = readSolo(useCampaignStore.getState().campaign);
    switch (source.kind) {
      case "ask":
        return ask(source.question, source.likelihood, tables, readPage);
      case "prompt":
        return prompt(tables, readPage);
      case "table":
        return rollPage(source.id, readPage);
    }
  };

  /** The editor of a page that was just opened takes a moment to appear. */
  const insertWhenReady = async (id: string, block: string) => {
    const mine = visit;
    const until = Date.now() + EDITOR_WAIT_MS;
    for (;;) {
      const outcome = insertBlock(id, block);
      if (outcome !== "loading" || Date.now() > until) return outcome;
      await new Promise((resolve) => setTimeout(resolve, EDITOR_POLL_MS));
      if (mine !== visit) return "closed";
    }
  };

  const openToday = async (): Promise<string | null> => {
    const mine = visit;
    const store = useCampaignStore.getState();
    // Another device, or a try whose reply was lost, may have written it.
    await store.refreshElements();
    if (mine !== visit) return null;
    const date = todayIso();
    const today = entryOn(useCampaignStore.getState().elements, date);
    if (today)
      return (await store.navigate(today.id)) === "main" && mine === visit
        ? today.id
        : null;
    const made = await store.createElement("journal", defaultEntryName(date), {
      date,
      scope: { type: "campaign" },
    });
    return made &&
      mine === visit &&
      useCampaignStore.getState().selectedId === made.id
      ? made.id
      : null;
  };

  return {
    open: true,
    ...EMPTY,

    setOpen: (open) => set({ open }),
    setQuestion: (question) => set({ question }),
    setLikelihood: (likelihood) => set({ likelihood }),
    show: (key) => set({ shown: key, notice: undefined }),

    async roll(source) {
      if (!useCampaignStore.getState().campaign) return;
      const mine = ++press;
      set({ rolling: true, problem: undefined });
      try {
        const answer = await make(source);
        if (mine !== press) return;
        push({ ...answer, source });
        if (source.kind === "table")
          set((s) => ({
            recent: [
              source.id,
              ...s.recent.filter((id) => id !== source.id),
            ].slice(0, RECENT_TABLES),
          }));
        set({ rolling: false });
      } catch (err) {
        if (mine === press) set({ rolling: false, problem: errorMessage(err) });
      }
    },

    async add(entryId) {
      const result = get().results.find((r) => r.key === get().shown);
      if (!result || get().adding) return;
      const mine = visit;
      const finish = (notice: string) => {
        if (mine === visit) set({ adding: false, notice });
      };
      set({ adding: true, notice: undefined });
      const id = entryId ?? (await get().startToday());
      if (mine !== visit) return;
      if (!id) {
        finish(
          "Today’s entry is not open, so nothing was added. Check for unsaved edits, then try again.",
        );
        return;
      }
      const outcome = await insertWhenReady(id, blockFor(result));
      if (mine !== visit) return;
      const { elements } = useCampaignStore.getState();
      const name = elements.find((e) => e.id === id)?.name ?? "the entry";
      switch (outcome) {
        case "inserted":
          return finish(`Added to ${name}.`);
        case "closed":
          return finish(
            "Another page was opened, so nothing was added. Open the entry and try again.",
          );
        case "conflict":
          return finish("Choose a version of the entry first.");
        case "unclear":
          return finish(
            "Nothing was added, because it is unclear which part of this entry players can read. Check its Players know heading in Preview, or use Copy.",
          );
        case "loading":
          return finish("The entry is still loading. Try again in a moment.");
        case "failed":
          return finish(
            "This entry cannot hold the result as it is. Use Copy instead.",
          );
      }
    },

    startToday() {
      if (starting) return starting;
      set({ starting: true });
      const mine: Promise<string | null> = openToday().finally(() => {
        if (starting !== mine) return;
        starting = null;
        set({ starting: false });
      });
      starting = mine;
      return mine;
    },

    async setEnabled(enabled) {
      const { campaign, updateCampaignSettings } = useCampaignStore.getState();
      await updateCampaignSettings({ solo: withSolo(campaign, { enabled }) });
    },

    async chooseTable(oracle, id) {
      const { campaign, updateCampaignSettings } = useCampaignStore.getState();
      await updateCampaignSettings({
        solo: withSolo(campaign, { tables: { [oracle]: id } }),
      });
    },

    async copyStarters() {
      if (get().copying.busy) return;
      const { campaign, keepElement } = useCampaignStore.getState();
      if (!campaign) return;
      const mine = visit;
      const done = { ...get().copying.done };
      const attempts = { ...get().copying.attempts };
      set({ copying: { done, attempts, busy: true } });
      for (const oracle of ORACLES) {
        if (done[oracle]) continue;
        const attempt = attempts[oracle];
        const result = await keepElement(
          oraclePage(oracle, rulesOf(campaign)),
          attempt?.changed ? undefined : attempt,
        );
        if (mine !== visit) return;
        if ("error" in result) {
          attempts[oracle] = result.attempt;
          const message = `Not all tables were copied. ${result.error}`;
          set({ copying: { done, attempts, message } });
          return;
        }
        delete attempts[oracle];
        done[oracle] = result.element.id;
      }
      const { campaign: latest, updateCampaignSettings } =
        useCampaignStore.getState();
      const selected = await updateCampaignSettings({
        solo: withSolo(latest, { tables: done }),
      });
      if (mine !== visit) return;
      set({
        copying: selected
          ? {
              done: {},
              attempts: {},
              message: "Copied. Your campaign’s own tables are now used.",
            }
          : {
              done,
              attempts,
              message: "The tables were copied but could not be selected.",
            },
      });
    },
  };
});
