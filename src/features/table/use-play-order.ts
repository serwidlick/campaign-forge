import { useEffect, useState } from "react";
import { cueList } from "@/features/scenes/cue-list";
import type { Library } from "@/features/scenes/model";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  useRunSessionStore,
  type QueueEntry,
} from "@/stores/run-session-store";

/**
 * The play order beside Now playing. With Scenes open it is Run session's
 * own queue; otherwise the saved scenes are read once for this dialog, in
 * the play order. Showing a cue is `useShowCue`; `openInScenes` is the
 * fallback that stages a cue privately in Run session instead.
 */
export function usePlayOrder({
  playingSceneId,
  openScenes,
  close,
}: {
  playingSceneId?: string;
  /** Opens Scenes through its usual guards; false when a guard refuses. */
  openScenes?: () => Promise<boolean>;
  close: () => void;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const elements = useCampaignStore((s) => s.elements);
  const mounted = useRunSessionStore((s) => s.mounted);
  const shared = useRunSessionStore((s) => s.queue);
  const playlistName = useRunSessionStore((s) => s.playlistName);
  // Run session's place, or the cue last shown from Now playing.
  const occurrence = useRunSessionStore((s) => s.occurrence);
  const [read, setRead] = useState<{ scenes: Library["scenes"] } | string>();
  const reading = !mounted && !!campaignId && !!openScenes;
  useEffect(() => {
    if (!reading) return;
    let current = true;
    sceneCommand<Library>({ action: "list", campaignId }).then(
      (library) => current && setRead({ scenes: library.scenes }),
      (e) => current && setRead(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [reading, campaignId]);
  const queue: QueueEntry[] | undefined = mounted
    ? shared
    : reading && typeof read === "object"
      ? cueList(read.scenes, undefined, elements)
      : undefined;
  const error = !mounted && typeof read === "string" ? read : undefined;
  // That occurrence settles a scene that appears twice.
  const placed = queue?.findIndex((e) => e.cue.id === occurrence) ?? -1;
  const position = !playingSceneId
    ? -1
    : placed >= 0 && queue![placed]!.cue.sceneId === playingSceneId
      ? placed
      : (queue?.findIndex((e) => e.cue.sceneId === playingSceneId) ?? -1);
  function openInScenes(entry: QueueEntry) {
    if (entry.missing) return;
    const request = {
      cueId: entry.cue.id,
      sceneId: entry.cue.sceneId,
      playlist: useRunSessionStore.getState().active,
    };
    close();
    if (useRunSessionStore.getState().mounted)
      useRunSessionStore.getState().set({ request });
    else
      void openScenes?.().then((opened) => {
        if (opened) useRunSessionStore.getState().set({ request });
      });
  }
  return {
    queue: mounted || openScenes ? queue : undefined,
    playlistName: mounted ? playlistName : undefined,
    position,
    error,
    openInScenes,
  };
}

export type PlayOrder = ReturnType<typeof usePlayOrder>;
