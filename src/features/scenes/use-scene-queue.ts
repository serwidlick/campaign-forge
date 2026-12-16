import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useCampaignStore } from "@/stores/campaign-store";
import { screenAudience } from "@/features/table/screen-status";
import {
  cuePlace,
  type EditorRequest,
  shownPosition,
  useSceneQueueStore,
} from "@/stores/scene-queue-store";
import { cueStillAvailable } from "./cue-list";
import { useQueueData } from "./use-queue-data";
import { destinationKey, type DisplayRow } from "./display-status";
import type { Scene } from "./model";
import { SceneScreens } from "./screen-context";
import type { useScenes } from "./use-scenes";

export interface CuePreview {
  scene: Scene;
  destination: string;
}

export function useSceneQueue(
  editor: ReturnType<typeof useScenes>,
  switching: boolean,
  reset: () => void,
) {
  const controller = useContext(SceneScreens)?.controller;
  const inQueue = useSceneQueueStore((s) => s.inQueue);
  const place = useSceneQueueStore((s) => s.privateCue);
  const shown = useSceneQueueStore((s) => s.shown);
  const request = useSceneQueueStore((s) => s.request);
  const share = useSceneQueueStore.setState;
  const [preview, setPreview] = useState<CuePreview>();
  // A broken cue can be inspected and skipped without replacing the draft
  // or the saved place we can return to on another page.
  const [broken, setBroken] = useState<ReturnType<typeof cuePlace>>();
  const loading = editor.loading || editor.pending || switching;
  const { scenes, records } = editor.library;
  const { thumbnailVersion } = editor;
  const data = useQueueData(editor.library);
  const { active, queue, missing } = data;
  const selected = broken?.playlistId === active ? broken : place;
  const occurrence = selected?.playlistId === active ? selected : undefined;
  const index = occurrence
    ? queue.findIndex((entry) => entry.cue.id === occurrence.cueId)
    : queue.findIndex(
        (entry) => !entry.missing && entry.cue.sceneId === editor.scene.id,
      );
  const current = queue[index];
  const blocked =
    inQueue &&
    (missing ||
      !!current?.missing ||
      (!!occurrence &&
        (current?.cue.sceneId !== occurrence.sceneId ||
          current?.scene?.id !== editor.scene.id)));

  useLayoutEffect(() => {
    share({ editor: { scenes, records, thumbnailVersion } });
  }, [share, scenes, records, thumbnailVersion]);
  useLayoutEffect(() => () => share({ editor: undefined }), [share]);

  // Claim the request on arrival, before the initial library read. Waiting
  // belongs to this editor, so leaving the page cancels the request. A
  // Strict Mode effect replay cannot claim the same request twice.
  const waiting = useRef<{ wanted: EditorRequest; campaignId?: string } | null>(
    null,
  );
  useLayoutEffect(() => {
    if (!request) return;
    const wanted = useSceneQueueStore.getState().take();
    if (wanted)
      waiting.current = {
        wanted,
        campaignId: useCampaignStore.getState().campaign?.id,
      };
  }, [request]);

  // Return to the same saved cue across GM pages, never a live link or a
  // cached draft. An explicit open, a new draft or a user edit wins.
  const [opening] = useState(() => ({ scene: editor.scene, place }));
  // Copying or deleting from the inspector can replace the document without
  // a sidebar click. Let the new scene find its own place in the queue.
  useLayoutEffect(() => {
    if (
      place &&
      place.sceneId !== editor.scene.id &&
      (editor.scene !== opening.scene || editor.hasInitial)
    )
      share({ privateCue: undefined });
  }, [place, editor.scene, editor.hasInitial, opening, share]);
  const resume = useEffectEvent(() => {
    if (
      !place ||
      opening.place !== place ||
      editor.hasInitial ||
      editor.scene !== opening.scene ||
      editor.dirty ||
      editor.invalid ||
      waiting.current
    )
      return;
    // Now playing may have switched playlists on another page. Reopen
    // the private document independently of the currently displayed list.
    const saved = scenes.find((scene) => scene.id === place.sceneId);
    if (saved) void editor.navigate(saved);
  });
  useEffect(() => {
    // Returning through Media leaves the untouched draft under a dialog.
    if (editor.loaded && !editor.modalOpen) resume();
  }, [editor.loaded, editor.modalOpen]);

  function stop() {
    setPreview(undefined);
    controller?.stopLive();
    controller?.closePanel();
  }
  function setInQueue(next: boolean) {
    setPreview(undefined);
    if (!next) setBroken(undefined);
    share({ inQueue: next });
  }
  function openLibrary() {
    setPreview(undefined);
    setBroken(undefined);
    share({ privateCue: undefined, inQueue: false });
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
      setBroken(cuePlace(entry));
      return;
    }
    // A cue ID can survive reassignment to a different document while
    // Library is open. Reuse edits only for the same scene and occurrence.
    if (
      position === index &&
      entry.scene.id === editor.scene.id &&
      !blocked &&
      (review || editor.dirty)
    ) {
      stop();
      setBroken(undefined);
      share({ privateCue: cuePlace(entry) });
      if (review) setPreview({ scene: editor.scene, destination });
      reset();
      return true;
    }
    // Staging owns live teardown and the draft guard. The two branches above
    // stay on the current draft and must dismiss the old output themselves.
    setPreview(undefined);
    const loaded = await editor.stage(entry.scene.id, (library) =>
      cueStillAvailable(entry, library, useCampaignStore.getState().elements),
    );
    if (loaded) {
      setBroken(undefined);
      share({ privateCue: cuePlace(entry) });
      if (review) setPreview({ scene: loaded, destination });
      reset();
      return true;
    }
  }
  // Only switch sidebars after the draft guard and the fresh read succeed.
  const openRequested = useEffectEvent(async () => {
    const pending = waiting.current;
    waiting.current = null;
    if (
      !pending ||
      pending.campaignId !== useCampaignStore.getState().campaign?.id
    )
      return;
    const { wanted } = pending;
    if (!("cueId" in wanted)) {
      if (wanted.sceneId === editor.scene.id) stop();
      else if (!(await editor.stage(wanted.sceneId))) return;
      openLibrary();
      reset();
      return;
    }
    const position = queue.findIndex(
      (entry) =>
        entry.cue.id === wanted.cueId && entry.cue.sceneId === wanted.sceneId,
    );
    if (
      wanted.playlistId !== active ||
      position < 0 ||
      queue[position]!.missing
    ) {
      editor.setError(
        "That cue changed before it could be opened. Choose it again.",
      );
      return;
    }
    if (await stage(position)) setInQueue(true);
  });
  useEffect(() => {
    if (!waiting.current || loading || !editor.loaded || editor.modalOpen)
      return;
    // After this render commits, so staging starts from settled state.
    const timer = setTimeout(openRequested);
    return () => clearTimeout(timer);
  }, [request, loading, editor.loaded, editor.modalOpen]);
  return {
    ...data,
    inQueue,
    setInQueue,
    openLibrary,
    onScreen(row: DisplayRow) {
      if (!row.active || !row.sceneId) return;
      const status = controller?.state.getState().status;
      const position = shownPosition(
        queue,
        shown,
        status,
        [row.target],
        row.sceneId,
      );
      return queue[position];
    },
    current,
    index,
    stage,
    preview,
    clearPreview: () => setPreview(undefined),
    canPreview: !!controller && !editor.invalid && !editor.offline,
    openLive: (scene: Scene) => {
      const status = controller?.state.getState().status;
      const targets = screenAudience(status ?? null).targets.map(
        (s) => s.target,
      );
      const entry =
        queue[shownPosition(queue, shown, status, targets, scene.id)];
      setBroken(undefined);
      share({ privateCue: entry ? cuePlace(entry) : undefined });
    },
    blocked,
    loading,
    stop,
  };
}
