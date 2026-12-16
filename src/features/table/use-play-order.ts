import { useEffect, useState } from "react";
import { cuePlace, type QueueEntry } from "@/features/scenes/cue-list";
import { useQueueData } from "@/features/scenes/use-queue-data";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { ScreenStatus } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  shownPosition,
  useSceneQueueStore,
  type EditorRequest,
  type QueueLibrary,
} from "@/stores/scene-queue-store";

/** Outside Scenes, read the saved library once for this dialog. Only
 * cue identities and the playlist choice travel between pages. */
export function usePlayOrder({
  playingSceneId,
  status,
  targets,
  openScenes,
  close,
}: {
  playingSceneId?: string;
  status: ScreenStatus | null;
  targets?: number[];
  /** Opens Scenes through its usual guards; false when a guard refuses. */
  openScenes?: () => Promise<boolean>;
  close: () => void;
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
    let current = true;
    sceneCommand<QueueLibrary>({
      action: "list",
      campaignId,
      layoutsOnly: true,
    }).then(
      ({ scenes, records }) =>
        current && setRead({ campaignId, library: { scenes, records } }),
      (e) => current && setRead({ campaignId, error: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [reading, campaignId]);
  const local = reading && read?.campaignId === campaignId ? read : undefined;
  const library = editor ?? local?.library;
  const loading = reading && !!campaignId && !local;
  const data = useQueueData(library);
  const position = shownPosition(
    data.queue,
    shown,
    status,
    targets,
    playingSceneId,
  );

  // A playlist can omit the playing scene or contain only a broken link
  // to it. The saved document is still available through the library.
  const occurrence = data.queue[position];
  const playingScene =
    occurrence?.scene ??
    (playingSceneId
      ? library?.scenes.find((scene) => scene.id === playingSceneId)
      : undefined);

  async function requestEditor(request: EditorRequest) {
    if (!editor && !openScenes) return;
    close();
    if (openScenes && !(await openScenes())) return;
    if (campaignId === useCampaignStore.getState().campaign?.id)
      useSceneQueueStore.setState({ request });
  }
  function openInScenes(entry: QueueEntry) {
    if (!entry.missing && entry.scene) return requestEditor(cuePlace(entry));
  }
  return {
    ...data,
    // Reserve the rail before the off-page library read finishes.
    queue: library || loading || local?.error ? data.queue : undefined,
    loading,
    thumbnailVersion: editor?.thumbnailVersion ?? 0,
    position,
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
