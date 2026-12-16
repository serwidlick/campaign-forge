import { useMemo } from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  useSceneQueueStore,
  type QueueLibrary,
} from "@/stores/scene-queue-store";
import { cueList } from "./cue-list";
import { recordsOf } from "./records";

/** Both views resolve exactly the same saved cues and private beat links.
 * Changing the list never opens a draft or sends anything to a screen. */
export function useQueueData(library?: QueueLibrary) {
  const active = useSceneQueueStore((s) => s.active);
  const records = library?.records;
  const scenes = library?.scenes;
  const playlists = useMemo(() => recordsOf(records, "playlist"), [records]);
  const playlist = playlists.find((p) => p.id === active);
  const elements = useCampaignStore((s) => (playlist ? s.elements : undefined));
  const missing = !!library && !!active && !playlist;
  const queue = useMemo(
    () => (!scenes || missing ? [] : cueList(scenes, playlist, elements)),
    [scenes, playlist, elements, missing],
  );
  const select = (id: string) => useSceneQueueStore.setState({ active: id });
  return { active, playlist, playlists, missing, queue, select };
}
