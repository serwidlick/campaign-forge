import { useContext, useMemo, useState } from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import { cueList } from "./cue-list";
import { recordsOf } from "./records";
import { SceneScreens } from "./screen-context";
import type { useScenes } from "./use-scenes";

export function useRunSession(
  editor: ReturnType<typeof useScenes>,
  reset: () => void,
) {
  const elements = useCampaignStore((s) => s.elements);
  const controller = useContext(SceneScreens)?.controller;
  const [running, setRunning] = useState(false);
  const [active, setActive] = useState("");
  const [occurrence, setOccurrence] = useState<string>();
  const { loading } = editor;
  const { library } = editor;
  const playlists = useMemo(
    () => recordsOf(library.records, "playlist"),
    [library.records],
  );
  const playlist = playlists.find((p) => p.id === active);
  const missing = !!active && !playlist;
  const queue = useMemo(
    () => (missing ? [] : cueList(library.scenes, playlist, elements)),
    [library.scenes, playlist, elements, missing],
  );
  const index = occurrence
    ? queue.findIndex((entry) => entry.cue.id === occurrence)
    : queue.findIndex((entry) => entry.cue.sceneId === editor.scene.id);
  const current = queue[index];
  const blocked =
    running &&
    (missing ||
      !!current?.missing ||
      (!!occurrence && current?.scene?.id !== editor.scene.id));
  function stop() {
    controller?.stopLive();
    controller?.closePanel();
  }
  function mode(next: boolean) {
    stop();
    setRunning(next);
    setOccurrence(undefined);
    reset();
  }
  function select(id: string) {
    stop();
    setActive(id);
    setOccurrence(undefined);
  }
  async function stage(position: number) {
    const entry = queue[position];
    if (!entry || loading || editor.pending) return;
    stop();
    if (entry.missing || !entry.scene) {
      setOccurrence(entry.cue.id);
      reset();
      return;
    }
    const loaded = await editor.stage(entry.scene.id, (library) => {
      if (!playlist) return true;
      const saved = recordsOf(library.records, "playlist").find(
        (p) => p.id === playlist.id,
      );
      if (!saved || saved.revision !== playlist.revision) return false;
      const cue = cueList(
        library.scenes,
        saved,
        useCampaignStore.getState().elements,
      ).find((c) => c.cue.id === entry.cue.id);
      return !!cue && !cue.missing && cue.scene?.id === entry.cue.sceneId;
    });
    if (loaded) {
      setOccurrence(entry.cue.id);
      reset();
    }
  }
  return {
    running,
    mode,
    select,
    active,
    playlist,
    playlists,
    queue,
    current,
    index,
    stage,
    blocked,
    loading,
    missing,
    stop,
  };
}
