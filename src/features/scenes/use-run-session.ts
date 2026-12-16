import {
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  closeRunSession,
  useRunSessionStore,
} from "@/stores/run-session-store";
import { cueList } from "./cue-list";
import { destinationKey } from "./display-status";
import type { Scene } from "./model";
import { recordsOf } from "./records";
import { SceneScreens } from "./screen-context";
import type { useScenes } from "./use-scenes";

export interface CuePreview {
  scene: Scene;
  destination: string;
}

export function useRunSession(
  editor: ReturnType<typeof useScenes>,
  switching: boolean,
  reset: () => void,
) {
  const elements = useCampaignStore((s) => s.elements);
  const controller = useContext(SceneScreens)?.controller;
  // Shared with Now playing, which can ask for a cue to be staged.
  const running = useRunSessionStore((s) => s.running);
  const active = useRunSessionStore((s) => s.active);
  const occurrence = useRunSessionStore((s) => s.occurrence);
  const request = useRunSessionStore((s) => s.request);
  const share = useRunSessionStore((s) => s.set);
  const setRunning = (next: boolean) => share({ running: next });
  const setActive = (next: string) => share({ active: next });
  const setOccurrence = (next?: string) => share({ occurrence: next });
  const [preview, setPreview] = useState<CuePreview>();
  const loading = editor.loading || editor.pending || switching;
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
  // The state lives only as long as Scenes is open, as it always has.
  useEffect(() => {
    share({ mounted: true });
    return closeRunSession;
  }, [share]);
  const blocked =
    running &&
    (missing ||
      !!current?.missing ||
      (!!occurrence && current?.scene?.id !== editor.scene.id));
  const staged = running && !blocked ? current?.cue.id : undefined;
  useEffect(() => {
    share({ queue, playlistName: playlist?.name, staged });
  }, [share, queue, playlist?.name, staged]);
  function stop() {
    setPreview(undefined);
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
  async function stage(position: number, review = false) {
    const entry = queue[position];
    const screen = controller?.state.getState();
    // closePanel would otherwise cancel the pending destination choice
    // and leave the previous screen selected for this cue.
    if (!entry || loading || screen?.busy === "select") return;
    if (review && (!screen || editor.offline || editor.invalid)) return;
    const destination = destinationKey(screen?.status ?? null);
    if (entry.missing || !entry.scene) {
      stop();
      setOccurrence(entry.cue.id);
      reset();
      return;
    }
    // Previewing the staged cue should keep its private edits. A second
    // occurrence of the same scene is a separate load, with its own guard.
    if (review && position === index && !blocked) {
      stop();
      setPreview({ scene: editor.scene, destination });
      reset();
      return;
    }
    // Staging owns live teardown and the draft guard. The two branches above
    // stay on the current draft and must dismiss the old output themselves.
    setPreview(undefined);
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
      if (review) setPreview({ scene: loaded, destination });
      reset();
    }
  }
  // A cue chosen in Now playing: stage exactly that cue, once, or nothing.
  const takeRequest = useEffectEvent(() => {
    const wanted = useRunSessionStore.getState().take();
    if (!wanted) return;
    const position = queue.findIndex(
      (entry) =>
        entry.cue.id === wanted.cueId && entry.cue.sceneId === wanted.sceneId,
    );
    if (
      wanted.playlist !== active ||
      position < 0 ||
      queue[position]!.missing
    ) {
      editor.setError(
        "That cue changed before it could be staged. Choose it again.",
      );
      return;
    }
    if (!running) mode(true);
    void stage(position);
  });
  useEffect(() => {
    if (!request || loading || !editor.loaded) return;
    // After this render commits, so staging starts from settled state.
    const timer = setTimeout(takeRequest);
    return () => clearTimeout(timer);
  }, [request, loading, editor.loaded]);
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
    preview,
    clearPreview: () => setPreview(undefined),
    canPreview: !!controller && !editor.invalid && !editor.offline,
    openLive: (scene: Scene) => {
      if (scene.id !== current?.cue.sceneId) setOccurrence(undefined);
    },
    blocked,
    loading,
    missing,
    stop,
  };
}
