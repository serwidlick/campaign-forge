import { create } from "zustand";

import type { TablePage } from "@/features/tables/roll-table";
import { rulesOf } from "@/features/templates/rulesets";
import { errorMessage, storage } from "@/lib/tauri";
import { RANDOM_TABLE_KIND } from "@/lib/types";
import { useCampaignStore, type KeepAttempt } from "@/stores/campaign-store";

import {
  NPC_LINES,
  linkFromSession,
  npcName,
  npcPage,
  readNpcTables,
  rollNpcLine,
  starterPage,
  withNpcTables,
  type NpcLine,
  type NpcText,
  type RolledLine,
} from "./npc-model";

const REMEMBERED = 10;

export interface Npc {
  key: number;
  lines: Record<NpcLine, RolledLine>;
  saving?: boolean;
  /** The page written from these lines, until they change again. */
  kept?: { id: string; name: string };
  /** A half-written page that Keep has to finish. */
  attempt?: KeepAttempt;
  error?: string;
  /** What became of adding the kept page to a session. */
  linked?: string;
}

interface Copying {
  busy?: boolean;
  message?: string;
  /** Pages already written, so a retry never makes them twice. */
  done: Partial<Record<NpcLine, string>>;
  attempts: Partial<Record<NpcLine, KeepAttempt>>;
}

interface ImproviseState {
  /** Oldest first. Memory only: closing the campaign drops them. */
  npcs: Npc[];
  /** The one in the panel. */
  at: number;
  rolling: boolean;
  copying: Copying;
  roll: () => Promise<void>;
  reroll: (line: NpcLine) => Promise<void>;
  edit: (line: NpcLine, text: string) => void;
  step: (by: -1 | 1) => void;
  keep: () => Promise<void>;
  addToSession: (sessionId: string) => Promise<void>;
  chooseTable: (line: NpcLine, id: string | null) => Promise<void>;
  copyStarters: () => Promise<void>;
}

export const textOf = (npc: Npc): NpcText => ({
  name: npc.lines.name.text,
  want: npc.lines.want.text,
  quirk: npc.lines.quirk.text,
});

/** Links to pages of a known other kind need no read: they are just links. */
export async function readPage(id: string): Promise<TablePage> {
  const known = useCampaignStore.getState().elements.find((e) => e.id === id);
  if (known && known.type !== RANDOM_TABLE_KIND)
    return { id, type: known.type, name: known.name, body: "" };
  return storage.readElement(id);
}

const EMPTY = {
  npcs: [] as Npc[],
  at: 0,
  rolling: false,
  copying: { done: {}, attempts: {} } as Copying,
};

export const useImproviseStore = create<ImproviseState>((set, get) => {
  // Replies that belong to a closed campaign or an older press are dropped.
  let visit = 0;
  let press = 0;
  let keys = 0;
  const changes = new Map<string, number>();
  const touch = (key: number, line: NpcLine) => {
    const id = `${key} ${line}`;
    const mine = (changes.get(id) ?? 0) + 1;
    changes.set(id, mine);
    return () => changes.get(id) === mine;
  };

  useCampaignStore.subscribe((next, previous) => {
    if (
      next.campaign?.id === previous.campaign?.id &&
      next.campaign?.path === previous.campaign?.path
    )
      return;
    visit++;
    press++;
    changes.clear();
    set(EMPTY);
  });

  const current = () => get().npcs[get().at];
  const patch = (key: number, change: (npc: Npc) => Partial<Npc>) =>
    set((s) => ({
      npcs: s.npcs.map((npc) =>
        npc.key === key ? { ...npc, ...change(npc) } : npc,
      ),
    }));
  const setLine = (key: number, line: NpcLine, value: RolledLine) =>
    patch(key, (npc) =>
      npc.saving
        ? {}
        : {
            lines: { ...npc.lines, [line]: value },
            kept: undefined,
            linked: undefined,
          },
    );
  const rollLine = (line: NpcLine) =>
    rollNpcLine(
      line,
      readNpcTables(useCampaignStore.getState().campaign)[line],
      readPage,
    );

  return {
    ...EMPTY,

    async roll() {
      if (!useCampaignStore.getState().campaign) return;
      const mine = ++press;
      set({ rolling: true });
      const [name, want, quirk] = await Promise.all([
        rollLine("name"),
        rollLine("want"),
        rollLine("quirk"),
      ]);
      if (mine !== press) return;
      set((s) => {
        const npcs = [...s.npcs, { key: ++keys, lines: { name, want, quirk } }];
        // A page still being written outlives the rest of the history.
        if (npcs.length > REMEMBERED) {
          const oldest = npcs.findIndex((npc) => !npc.attempt && !npc.saving);
          npcs.splice(oldest, 1);
        }
        return { npcs, at: npcs.length - 1, rolling: false };
      });
    },

    async reroll(line) {
      const npc = current();
      if (!npc || npc.saving) return;
      const latest = touch(npc.key, line);
      const rolled = await rollLine(line);
      if (latest()) setLine(npc.key, line, rolled);
    },

    edit(line, text) {
      const npc = current();
      if (!npc || npc.saving || npc.lines[line].text === text) return;
      touch(npc.key, line);
      setLine(npc.key, line, { text });
    },

    step(by) {
      set((s) => ({
        at: Math.max(0, Math.min(s.npcs.length - 1, s.at + by)),
      }));
    },

    async keep() {
      const npc = current();
      if (!npc || npc.saving || npc.kept || npc.attempt?.changed) return;
      const { campaign, keepElement } = useCampaignStore.getState();
      const text = textOf(npc);
      if (!campaign || !npcName(text)) return;
      const mine = visit;
      patch(npc.key, () => ({ saving: true, error: undefined }));
      const result = await keepElement(
        npcPage(text, rulesOf(campaign)),
        npc.attempt,
      );
      if (mine !== visit) return;
      patch(npc.key, () =>
        "element" in result
          ? {
              saving: false,
              attempt: undefined,
              kept: { id: result.element.id, name: result.element.name },
            }
          : {
              saving: false,
              error: result.error,
              // With no page and no doubt about it, Keep simply starts over.
              attempt: result.attempt,
            },
      );
    },

    async addToSession(sessionId) {
      const npc = current();
      if (!npc?.kept || npc.saving) return;
      const { kept, key } = npc;
      const { changeBody, elements } = useCampaignStore.getState();
      const name = elements.find((e) => e.id === sessionId)?.name ?? "session";
      const mine = visit;
      patch(key, () => ({ saving: true, linked: undefined }));
      let linked = `Added to ${name}.`;
      try {
        await changeBody(sessionId, (body) => {
          const next = linkFromSession(body, kept);
          if (next === body) linked = `Already in ${name}.`;
          return next;
        });
      } catch (err) {
        linked = errorMessage(err);
      }
      if (mine === visit) patch(key, () => ({ saving: false, linked }));
    },

    async chooseTable(line, id) {
      const { campaign, updateCampaignSettings } = useCampaignStore.getState();
      await updateCampaignSettings({
        improvise: withNpcTables(campaign, { [line]: id }),
      });
    },

    async copyStarters() {
      if (get().copying.busy) return;
      const { campaign, keepElement } = useCampaignStore.getState();
      if (!campaign) return;
      const mine = visit;
      const done = { ...get().copying.done };
      const attempts = { ...get().copying.attempts };
      const finish = (message: string, clear = false) =>
        set({
          copying: clear
            ? { done: {}, attempts: {}, message }
            : { done, attempts, message },
        });
      set({ copying: { done, attempts, busy: true } });
      for (const line of NPC_LINES) {
        if (done[line]) continue;
        const result = await keepElement(
          starterPage(line, rulesOf(campaign)),
          attempts[line]?.changed ? undefined : attempts[line],
        );
        if (mine !== visit) return;
        if ("error" in result) {
          attempts[line] = result.attempt;
          finish(`Not all lists were copied. ${result.error}`);
          return;
        }
        delete attempts[line];
        done[line] = result.element.id;
      }
      const { campaign: latest, updateCampaignSettings } =
        useCampaignStore.getState();
      const selected = await updateCampaignSettings({
        improvise: withNpcTables(latest, done),
      });
      if (mine !== visit) return;
      if (selected)
        finish("Copied. Your campaign’s own lists are now used.", true);
      else finish("The lists were copied but could not be selected.");
    },
  };
});
