import { useEffect, useState } from "react";
import { pendingSwitch } from "./now-playing-screens";
import { cuePlace, type QueueEntry } from "@/features/scenes/cue-list";
import { useQueueData } from "@/features/scenes/use-queue-data";
import { readSceneLibrary } from "@/features/scenes/library/read-library";
import { errorMessage, storage } from "@/lib/tauri";
import type { ScreenStatus } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  shownPosition,
  useSceneQueueStore,
  type EditorRequest,
  type QueueLibrary,
} from "@/stores/scene-queue-store";

/** Outside Scenes, keep the saved library current while this dialog is open. Only
 * cue identities and the playlist choice travel between pages. */
export function usePlayOrder({
  playingSceneId,
  status,
  targets,
  openScenes,
  close,
  protect,
}: {
  playingSceneId?: string;
  status: ScreenStatus | null;
  targets?: number[];
  /** Opens Scenes through its usual guards; false when a guard refuses. */
  openScenes?: () => Promise<boolean>;
  close: () => void;
  protect: (action: () => void) => void;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const editor = useSceneQueueStore((s) => s.editor);
  const shown = useSceneQueueStore((s) => s.shown);
  const [read, setRead] = useState<{
    campaignId: string;
    library?: QueueLibrary;
    error?: string;
  }>();
  const reading = !editor && !!openScenes;
  useEffect(() => {
    if (!reading || !campaignId) return;
    let active = true;
    let revision = 0;
    function refresh() {
      const ticket = ++revision;
      readSceneLibrary(campaignId, true).then(
        ({ scenes, records }) =>
          active &&
          ticket === revision &&
          setRead({ campaignId: campaignId!, library: { scenes, records } }),
        (e) =>
          active &&
          ticket === revision &&
          setRead({ campaignId: campaignId!, error: errorMessage(e) }),
      );
    }
    const stop = storage.onFilesChanged((changes) => {
      if (active && changes.scenesChanged) refresh();
    });
    refresh();
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten());
    };
  }, [reading, campaignId]);
  const local = reading && read?.campaignId === campaignId ? read : undefined;
  const library = editor ?? local?.library;
  const loading = reading && !!campaignId && !local;
  const data = useQueueData(library);
  // The navigation cursor follows an accepted request immediately.
  // Media controls continue to address only the committed presentation.
  const pending = status && targets && pendingSwitch(status, targets);
  const livePosition = shownPosition(
    data.queue,
    shown,
    status,
    targets,
    playingSceneId,
  );
  const position = pending?.sceneId
    ? shownPosition(
        data.queue,
        shown,
        status,
        targets,
        pending.sceneId,
        pending.id,
      )
    : livePosition;

  // A playlist can omit the playing scene or contain only a broken link
  // to it. The saved document is still available through the library.
  const occurrence = data.queue[livePosition];
  const playingScene =
    occurrence?.scene ??
    (playingSceneId
      ? library?.scenes.find((scene) => scene.id === playingSceneId)
      : undefined);

  function requestEditor(request: EditorRequest) {
    protect(async () => {
      if (!editor && !openScenes) return;
      close();
      if (openScenes && !(await openScenes())) return;
      if (campaignId === useCampaignStore.getState().campaign?.id)
        useSceneQueueStore.setState({ request });
    });
  }
  function openInScenes(entry: QueueEntry) {
    if (!entry.missing && entry.scene) return requestEditor(cuePlace(entry));
  }
  return {
    ...data,
    // Reserve the rail before the off-page library read finishes.
    queue: library || loading || local?.error ? data.queue : undefined,
    loading,
    position,
    livePosition,
    requested: !!pending?.sceneId,
    error: local?.error,
    playingScene,
    openPlaying: playingScene
      ? () =>
          requestEditor(
            occurrence && !occurrence.missing
              ? cuePlace(occurrence)
              : { sceneId: playingScene.id },
          )
      : undefined,
    openInScenes,
  };
}

export type PlayOrder = ReturnType<typeof usePlayOrder>;
