import { useCallback, useMemo, useRef, useState } from "react";
import type { ScreenReceipt } from "@/features/table/screen-controller";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import type { ScreenSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { useSceneLibrary } from "../library/use-scene-library";
import {
  duplicate,
  newScene,
  openDraft,
  playOrder,
  sameLayout,
  type Scene,
} from "../model";
import type { SceneRecord } from "../records";
import { useSceneDraft } from "./use-scene-draft";

// Own the relationship between the private draft, the saved revision and
// any live copy. The navigation guard decides when it is safe to open another.
export function useSceneDocument(initial: Scene | undefined, offline: boolean) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [error, setError] = useState("");
  const {
    library,
    thumbnailVersion,
    artVersion,
    loaded,
    libraryUnavailable,
    refresh,
    readLibrary,
    writeAndRefresh,
  } = useSceneLibrary(campaignId, offline, setError);
  const [writing, setWriting] = useState<{ conflict: boolean } | null>(null);
  const pending = writing !== null;
  const [live, setLive] = useState<Scene | null>(null);
  const receipt = useRef<ScreenReceipt | undefined>(undefined);
  const [lost, setLost] = useState<Scene | null>(null);
  const confirm = useCallback((next: Scene | null, proof?: ScreenReceipt) => {
    receipt.current = proof;
    setLive(next);
    if (next) setLost(null);
  }, []);
  // A link belongs to this opening of the editor. Reopening a library entry
  // (even one with the same id) must never resume publication.
  const [liveOrigin, setLiveOrigin] = useState<Scene | null>(null);
  const busy = useRef(false);
  const editing = useSceneDraft(initial, busy);
  const { draft } = editing;
  const { invalid } = editing.controls;
  const { scene } = draft;
  const { scenes } = library;
  const index = useMemo(
    () => scenes.findIndex((s) => s.id === scene.id),
    [scenes, scene.id],
  );
  const current = scenes[index];
  // A save can return the new revision before the refreshed library does.
  // Keep the previous conflict state until both sides have settled.
  const conflict =
    writing?.conflict ??
    (loaded && !!scene.id && (!current || current.revision !== scene.revision));
  const saved = sameLayout(scene, current);
  const liveOnly = !saved && live === scene;
  const dirty =
    (draft.saved !== scene || lost === scene) && !saved && !liveOnly;
  const endOrder = (scenes.at(-1)?.order ?? 0) + 10;

  // A failed write never substitutes the new disk revision into the draft.
  // In particular a GM may still save the rejected change as a separate scene.
  async function write<T>(job: () => Promise<T>): Promise<T | false> {
    if (busy.current) return false;
    if (offline) {
      setError(
        "Reconnect to the host before saving. Your draft is still here.",
      );
      return false;
    }
    busy.current = true;
    setWriting({ conflict });
    setError("");
    try {
      return await writeAndRefresh(job);
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setWriting(null);
      busy.current = false;
    }
  }

  function open(
    next: Scene,
    mode: "saved" | "new" | "live",
    source = next,
    proof?: ScreenReceipt,
  ) {
    editing.open(openDraft(next, mode === "saved" ? next : null));
    // The screen receipt and controller identify the exact host response,
    // even when the editor can use a newer, otherwise identical disk copy.
    confirm(mode === "live" ? source : null, proof);
    setLost(null);
    setLiveOrigin(mode === "live" ? source : null);
    setError("");
  }

  function save(next = scene, background = false) {
    if (invalid && !background) {
      setError("Correct the layer dimensions before saving.");
      return Promise.resolve(false as const);
    }
    return write(async () => {
      const updated = await sceneCommand<Scene>({
        action: "save",
        campaignId,
        scene: next.id ? next : { ...next, order: endOrder },
      });
      const saved = openDraft(updated);
      if (!background) {
        editing.saved(saved);
        if (updated.id !== scene.id) {
          confirm(null);
          setLiveOrigin(null);
        }
      }
      return saved;
    });
  }

  function saveRecord(record: SceneRecord) {
    return write(() =>
      sceneCommand<SceneRecord>({ action: "saveRecord", campaignId, record }),
    );
  }

  function moveToTrash(targets: ScreenSummary[], epoch?: string) {
    return write(async () => {
      await sceneCommand({
        action: "delete",
        campaignId,
        id: scene.id,
        revision: scene.revision,
        epoch,
        copies: targets.map(({ target, revision, variant }) => ({
          target,
          revision,
          variant: variant ?? null,
        })),
      });
      open(newScene(), "saved");
      return true;
    });
  }

  function restore(entry: Scene) {
    return write(() =>
      sceneCommand<Scene>({
        action: "restore",
        campaignId,
        id: entry.id,
        revision: entry.revision,
      }),
    );
  }

  function reorder(step: 1 | -1) {
    const order = playOrder(scenes, index, step);
    if (order !== undefined && saved) void save({ ...scene, order });
  }

  return {
    campaignId,
    draft,
    busy,
    receipt,
    lost,
    open,
    save,
    moveToTrash,
    readLibrary,
    controls: {
      ...editing.controls,
      saved,
      live,
      liveOrigin,
      liveOnly,
      dirty,
      conflict,
      pending,
      error,
      setError,
      library,
      loaded,
      libraryUnavailable,
      current,
      index,
      endOrder,
      refresh,
      artVersion,
      thumbnailVersion,
      saveRecord,
      restore,
      offline,
      reorder,
      save: async () => !!(await save()),
      copy: async () => !!(await save(duplicate(scene, endOrder))),
      variant: async (name: string) =>
        !invalid &&
        !!(await save({ ...duplicate(scene, endOrder), name }, true)),
      saveCopy: async (variant: Scene) =>
        !!(await save(duplicate(variant, endOrder), true)),
      confirm,
      loseCopy: useCallback(
        (previous: Scene) => {
          setLost(previous);
          confirm(null);
        },
        [confirm],
      ),
    },
  };
}
