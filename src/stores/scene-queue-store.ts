import { create } from "zustand";
import {
  cueIndex,
  cuePlace,
  type CuePlace,
  type QueueEntry,
} from "@/features/scenes/cue-list";
import type { Library } from "@/features/scenes/model";
import { presentedMediaId } from "@/features/table/screen-status";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { useCampaignStore } from "./campaign-store";

export type QueueLibrary = Pick<Library, "scenes" | "records">;

// A playing scene can be outside the GM's selected playlist. In that
// case open the saved document directly, without inventing a cue.
export type EditorRequest = CuePlace | { sceneId: string };
type Shown = CuePlace & {
  epoch: string;
  pairingRevision?: number;
  occurrenceId: string;
};

interface QueueState {
  inQueue: boolean;
  /** The chosen scene playlist, or "" for the library play order. */
  active: string;
  privateCue?: CuePlace;
  shown: Partial<Record<number, Shown[]>>;
  /** Available only while the editor owns this library. */
  editor?: QueueLibrary;
  request?: EditorRequest;
  take: () => EditorRequest | undefined;
}

const initial = {
  inQueue: false,
  active: "",
  privateCue: undefined,
  shown: {},
  editor: undefined,
  request: undefined,
};

// Keep positions across GM pages. A campaign change drops all references,
// including a pending "Open in editor" request.
export const useSceneQueueStore = create<QueueState>((set, get) => ({
  ...initial,
  take: () => {
    const { request } = get();
    if (request) set({ request: undefined });
    return request;
  },
}));

useCampaignStore.subscribe((s, prev) => {
  if (s.campaign?.id !== prev.campaign?.id)
    useSceneQueueStore.setState(initial);
});

// Keep at most two receipts per screen. A video can buffer or fail while
// the previous occurrence is still playing, even for a repeat of one scene.
function matchingReceipt(
  shown: QueueState["shown"],
  epoch: string,
  screen: ScreenSummary,
  occurrence = screen.mediaShow ?? screen.presentationId,
) {
  return shown[screen.target]?.find(
    (receipt) =>
      receipt.epoch === epoch &&
      receipt.pairingRevision === screen.pairingRevision &&
      receipt.occurrenceId === occurrence,
  );
}

/** Only successful presentations move the live cursor. Always use the
 * actual recipients, independent of the editor's current destination. */
export function recordShownCue(
  entry: QueueEntry,
  targets: number[],
  next: ScreenStatus,
) {
  useSceneQueueStore.setState((state) => {
    const shown = { ...state.shown };
    for (const screen of next.screens ?? []) {
      if (!targets.includes(screen.target) || screen.phase !== "connected")
        continue;
      const occurrenceId = presentedMediaId(screen) ?? screen.presentationId;
      if (!occurrenceId) continue;
      const previous =
        screen.pendingPlayback &&
        matchingReceipt(state.shown, next.epoch, screen);
      const receipt = {
        ...cuePlace(entry),
        epoch: next.epoch,
        pairingRevision: screen.pairingRevision,
        // A still has no media program. Its Show ID survives a redraw,
        // but changes when another GM presents the same document again.
        occurrenceId,
      };
      shown[screen.target] = previous ? [receipt, previous] : [receipt];
    }
    return { shown };
  });
}

/** Screen reports supply the scene. A remembered place only disambiguates
 * repeated cues when the entire playing group agrees on the occurrence. */
export function shownPosition(
  queue: QueueEntry[],
  shown: QueueState["shown"],
  status: ScreenStatus | null | undefined,
  targets?: number[],
  sceneId?: string | null,
  pendingId?: string,
) {
  if (!sceneId) return -1;
  const receipts = targets?.map((target) => {
    const screen = status?.screens?.find((s) => s.target === target);
    if (
      status &&
      screen?.phase === "connected" &&
      (!pendingId || screen.pendingPlayback?.id === pendingId)
    )
      return matchingReceipt(shown, status.epoch, screen, pendingId);
  });
  const place = receipts?.[0];
  if (
    place &&
    place.sceneId === sceneId &&
    receipts?.every(
      (other) =>
        other?.playlistId === place.playlistId &&
        other.cueId === place.cueId &&
        other.sceneId === sceneId,
    )
  ) {
    const index = cueIndex(queue, place);
    if (index !== -1) return index;
  }
  return queue.findIndex((e) => !e.missing && e.cue.sceneId === sceneId);
}
