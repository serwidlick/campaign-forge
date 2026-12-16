import { create } from "zustand";

import type { cueList } from "@/features/scenes/cue-list";
import { useCampaignStore } from "./campaign-store";

export type QueueEntry = ReturnType<typeof cueList>[number];

/** A cue the GM chose in Now playing, for Run session to stage privately. */
export interface StageRequest {
  cueId: string;
  sceneId: string;
  /** The playlist the cue was chosen from; "" is the play order. */
  playlist: string;
}

interface RunSessionState {
  /** Scenes is open and its Run session state below is current. */
  mounted: boolean;
  running: boolean;
  /** The chosen playlist id, or "" for the play order. */
  active: string;
  /** The GM's place: the cue Run session staged, or the cue last shown
   * from Now playing. */
  occurrence?: string;
  /** The cue Run session shows as staged, if any. */
  staged?: string;
  /** The open Scenes screen's queue, shared so Now playing need not reread. */
  queue?: QueueEntry[];
  playlistName?: string;
  request?: StageRequest;
  set: (next: Partial<Omit<RunSessionState, "set" | "take">>) => void;
  /** Hand the pending request to exactly one caller. */
  take: () => StageRequest | undefined;
}

const closed = {
  mounted: false,
  running: false,
  active: "",
  occurrence: undefined,
  staged: undefined,
  queue: undefined,
  playlistName: undefined,
};

/**
 * Run session for this window, shared by Scenes and Now playing. It is the
 * GM's place in the session, never campaign content: nothing is saved, and
 * it starts again with each campaign.
 */
export const useRunSessionStore = create<RunSessionState>((set, get) => ({
  ...closed,
  request: undefined,
  set,
  take: () => {
    const { request } = get();
    if (request) set({ request: undefined });
    return request;
  },
}));

/** Scenes closed: its queue and place go with it, as they always have. */
export function closeRunSession() {
  useRunSessionStore.setState(closed);
}

useCampaignStore.subscribe((s, prev) => {
  if (s.campaign?.id !== prev.campaign?.id)
    useRunSessionStore.setState({ ...closed, request: undefined });
});
