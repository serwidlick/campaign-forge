import { useMemo } from "react";
import { create } from "zustand";

import {
  CAPTURE_LIMIT,
  failureOf,
  lengthOf,
  localStamp,
  oneLine,
  plainError,
  plural,
  unsentCount,
  type UnsentQueue,
} from "@/features/capture/capture-model";
import { rowId } from "@/lib/row-id";
import { captures, errorMessage, isRemoteGm } from "@/lib/tauri";
import type {
  Capture,
  CaptureList,
  CaptureOutcome,
  CaptureRef,
  DiskChanges,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";

/** The campaign new lines go to. */
interface Link {
  key: string;
  campaignId: string;
  name: string;
  /** Its files are on another computer, reached over the table. */
  remote: boolean;
}

/** Where the box is open: the strip under the window, or inside a dialog. */
export type CaptureSpot = "strip" | "dialog";

interface CaptureState {
  link: Link | null;
  /** The host can be reached; always true for a local campaign. */
  online: boolean;
  /**
   * Lines not confirmed by the host, by campaign. They are in memory only:
   * the files are the only copy of a campaign, and the box says that these
   * are not in them yet. A campaign's lines stay here when it is closed, and
   * are sent only when the same campaign is open again.
   */
  queues: Record<string, UnsentQueue>;
  sending: boolean;
  /** Why the last attempt failed, while lines are still waiting. */
  problem: string | null;
  /** Sending waits for the GM or for a new connection, not for a timer. */
  stopped: boolean;
  /** The host cannot save captures until it is updated. */
  outdated: boolean;
  /** The line saved last, for the confirmation in the box. */
  saved: { key: string; text: string } | null;
  /** The player preview is on screen: show nothing about captures. */
  hidden: boolean;
  open: CaptureSpot | null;

  /** The open campaign's captured lines, or null until they are read. */
  list: CaptureList | null;
  listError: string | null;

  setOnline: (online: boolean) => void;
  setHidden: (hidden: boolean) => void;
  setOpen: (open: CaptureSpot | null) => void;
  setDraft: (text: string) => void;
  /** Enter was pressed. False when there is nothing that can be saved. */
  capture: (now?: Date) => boolean;
  /** Try the waiting lines again now. */
  retry: () => Promise<void>;
  /** Forget an unsent line, or everything unsent for a campaign. */
  forget: (key: string, id?: string) => void;

  refresh: () => Promise<void>;
  filesChanged: (changes: DiskChanges) => void;
  edit: (line: CaptureRef, text: string) => Promise<void>;
  settle: (lines: CaptureRef[], outcome: CaptureOutcome) => Promise<void>;
}

/** How long to wait before trying an unreachable host again. */
const RETRY_MS = 5000;

export const OUTDATED =
  "Update the computer hosting this campaign to save captures.";

export const useCaptureStore = create<CaptureState>((set, get) => {
  let sending: Promise<void> | null = null;
  let asked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reads = 0;

  const patchQueue = (key: string, patch: Partial<UnsentQueue>) =>
    set((s) => {
      const link = s.link;
      const old =
        s.queues[key] ??
        (link?.key === key
          ? {
              campaignId: link.campaignId,
              campaignName: link.name,
              lines: [],
              draft: "",
            }
          : null);
      if (!old) return {};
      const queue = { ...old, ...patch };
      const queues = { ...s.queues };
      if (queue.lines.length || queue.draft) queues[key] = queue;
      else delete queues[key];
      return { queues };
    });

  const dropLine = (key: string, id: string) => {
    const lines = get().queues[key]?.lines;
    if (lines) patchQueue(key, { lines: lines.filter((l) => l.id !== id) });
  };

  /**
   * Sends one line at a time, oldest first. The campaign, the connection and
   * whether we are still a GM are checked again before each one. A line
   * leaves the queue only when the host answers with that line, and it keeps
   * its ID, so a retry after a lost answer finds the first copy.
   */
  async function sendAll() {
    let saved = false;
    for (;;) {
      const { link, online, stopped, queues } = get();
      if (!link || !online || stopped || link.remote !== isRemoteGm()) break;
      const line = queues[link.key]?.lines.find((l) => !l.refused);
      if (!line) break;
      const { id, time, text } = line;
      try {
        const answer = await captures.append(link.campaignId, {
          id,
          time,
          text,
        });
        if (answer?.id !== id) throw new Error("The host gave no answer.");
        saved = true;
        dropLine(link.key, id);
        set({ saved: { key: link.key, text }, problem: null });
      } catch (err) {
        const message = errorMessage(err);
        const failure = failureOf(message);
        const change = (next: { id?: string; refused?: string }) =>
          patchQueue(link.key, {
            lines: (get().queues[link.key]?.lines ?? []).map((l) =>
              l.id === id ? { ...l, ...next } : l,
            ),
          });
        if (failure === "taken") {
          change({ id: rowId() });
          continue;
        }
        if (failure === "refused") {
          change({ refused: plainError(message) });
          continue;
        }
        // The campaign may have been closed while this was on its way.
        if (get().link !== link) continue;
        set({
          problem: failure === "outdated" ? OUTDATED : plainError(message),
          outdated: failure === "outdated",
          stopped: failure !== "retry",
        });
        break;
      }
    }
    if (saved) void get().refresh();
  }

  function send(): Promise<void> {
    clearTimeout(timer);
    asked = true;
    sending ??= (async () => {
      set({ sending: true });
      try {
        // A line entered just as the last one finished must not be missed.
        while (asked) {
          asked = false;
          await sendAll();
        }
      } finally {
        sending = null;
        set({ sending: false });
        schedule();
      }
    })();
    return sending;
  }

  /** A host comes back by itself. A failing disk needs the GM first. */
  function schedule() {
    clearTimeout(timer);
    const { link, online, stopped, queues } = get();
    if (
      link?.remote &&
      online &&
      !stopped &&
      queues[link.key]?.lines.some((l) => !l.refused)
    )
      timer = setTimeout(() => void send(), RETRY_MS);
  }

  /** Follow the open campaign. Every opening is a fresh start. */
  function follow() {
    const { campaign } = useCampaignStore.getState();
    const remote = isRemoteGm();
    const key =
      campaign &&
      (remote
        ? `table:${campaign.id}`
        : `here:${campaign.id}:${campaign.path}`);
    if (key === (get().link?.key ?? null)) return;
    reads++;
    set({
      link:
        campaign && key
          ? { key, campaignId: campaign.id, name: campaign.name, remote }
          : null,
      problem: null,
      stopped: false,
      outdated: false,
      saved: null,
      open: null,
      list: null,
      listError: null,
    });
    if (!campaign) return;
    void get().refresh();
    void send();
  }
  useCampaignStore.subscribe((now, before) => {
    if (now.campaign !== before.campaign) follow();
  });

  /** Runs a change that answers with the whole list. */
  async function change(run: (campaignId: string) => Promise<CaptureList>) {
    const { link, online } = get();
    if (!link || !online)
      throw new Error("Wait until the hosting computer is back.");
    const read = ++reads;
    try {
      const list = await run(link.campaignId);
      if (get().link === link && read === reads) set({ list, listError: null });
      else void get().refresh();
    } catch (err) {
      void get().refresh();
      throw new Error(plainError(errorMessage(err)), { cause: err });
    }
  }

  return {
    link: null,
    online: true,
    queues: {},
    sending: false,
    problem: null,
    stopped: false,
    outdated: false,
    saved: null,
    hidden: false,
    open: null,
    list: null,
    listError: null,

    setOnline(online) {
      if (online === get().online) return;
      set({ online });
      if (!online) return;
      // A new connection: the host may have been updated or let us back in.
      set({ stopped: false, outdated: false, problem: null });
      void get().refresh();
      void send();
    },

    setHidden(hidden) {
      set(hidden ? { hidden, open: null } : { hidden });
    },

    setOpen(open) {
      set({ open, saved: null });
    },

    setDraft(text) {
      const { link } = get();
      if (link) patchQueue(link.key, { draft: oneLine(text) });
      set({ saved: null });
    },

    capture(now = new Date()) {
      const { link, queues } = get();
      const queue = link && queues[link.key];
      const text = queue ? queue.draft.trim() : "";
      if (!queue || !text || lengthOf(text) > CAPTURE_LIMIT) return false;
      patchQueue(link.key, {
        draft: "",
        lines: [...queue.lines, { id: rowId(), time: localStamp(now), text }],
      });
      // On this computer a new line is also a reason to try the disk again.
      if (!link.remote) set({ stopped: false });
      void send();
      return true;
    },

    async retry() {
      if (sending) await sending;
      set({ stopped: false, problem: null });
      await send();
    },

    forget(key, id) {
      if (id) dropLine(key, id);
      else patchQueue(key, { lines: [], draft: "" });
      if (!get().queues[key]?.lines.length) set({ problem: null });
    },

    async refresh() {
      const { link, online } = get();
      if (!link || !online) return;
      const read = ++reads;
      try {
        const list = await captures.list(link.campaignId);
        if (read === reads) set({ list, listError: null });
      } catch (err) {
        if (read !== reads) return;
        const message = errorMessage(err);
        const outdated = failureOf(message) === "outdated";
        set({
          listError: outdated ? OUTDATED : plainError(message),
          ...(outdated ? { outdated } : {}),
        });
      }
    },

    filesChanged(changes) {
      if (
        changes.capturesChanged ||
        (changes.listChanged && changes.campaignChanged)
      )
        void get().refresh();
    },

    edit: (line, text) =>
      change((campaignId) => captures.edit(campaignId, line, text)),

    settle: (lines, outcome) =>
      change((campaignId) => captures.settle(campaignId, lines, outcome)),
  };
});

/** The waiting lines of the open campaign, for a component. */
export function useWaitingCaptures(): Capture[] {
  const list = useCaptureStore((s) => s.list);
  return useMemo(() => waitingLines(list), [list]);
}

/** Lines not sorted yet, oldest first; none until the list is read. */
export function waitingLines(list: CaptureList | null): Capture[] {
  return list?.lines.filter((l) => !l.settled) ?? [];
}

/** Lines this window alone holds, whichever campaign they belong to. */
export function unsentCaptures(): number {
  return Object.values(useCaptureStore.getState().queues).reduce(
    (sum, queue) => sum + unsentCount(queue),
    0,
  );
}

/** Try once more to save what is waiting. True when nothing is left. */
export async function flushCaptures(): Promise<boolean> {
  const { link, queues, retry } = useCaptureStore.getState();
  if (link && queues[link.key]?.lines.length) await retry();
  return unsentCaptures() === 0;
}

/** Before the GM leaves this campaign: save, or ask. */
export async function leaveCaptures(): Promise<boolean> {
  await flushCaptures();
  const { link, queues } = useCaptureStore.getState();
  const count = link ? unsentCount(queues[link.key]) : 0;
  if (!link || !count) return true;
  return window.confirm(
    `${plural(count, "captured line is", "captured lines are")} not saved. ` +
      `This window keeps ${count === 1 ? "it" : "them"} until it closes, and saves ` +
      `${count === 1 ? "it" : "them"} only if you ` +
      `${link.remote ? "rejoin this campaign as a GM" : "open this campaign again"}. Leave now?`,
  );
}
