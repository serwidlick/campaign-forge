import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { destinationKey } from "./display-status";

import {
  hasLiveCopy,
  type ScreenReceipt,
  type createScreenController,
} from "@/features/table/screen-controller";
import { errorMessage } from "@/lib/tauri";
import { useSceneDocument } from "./editor/use-scene-document";
import { useScenePrompt } from "./editor/use-scene-prompt";
import { registerSceneGuard } from "./leave";
import { useMediaComplete } from "./media-jobs";
import {
  duplicate,
  sameLayout,
  type Draft,
  type Library,
  type Scene,
} from "./model";

const noScreen = () => () => {};

export function useScenes(
  initial?: Scene,
  modalOpen = false,
  controller?: ReturnType<typeof createScreenController>,
  offline = false,
) {
  const audience = useSyncExternalStore(
    controller?.state?.subscribe ?? noScreen,
    () => destinationKey(controller?.state?.getState().status ?? null),
  );
  const doc = useSceneDocument(initial, offline, audience);
  const {
    campaignId,
    draft,
    busy,
    receipt,
    lost,
    open,
    save,
    moveToTrash,
    readLibrary,
    controls,
  } = doc;
  const {
    library,
    scene,
    dirty,
    conflict,
    pending,
    invalid,
    saved,
    liveOnly,
    endOrder,
    refresh,
    setError,
  } = controls;
  const { scenes } = library;
  const { prompt, ask, asking } = useScenePrompt();
  const staging = useRef(false);
  const pendingMediaRefresh = useRef(false);
  const [loading, setLoading] = useState(false);

  // A delayed live response belongs only to the draft that requested it.
  const origin = useMemo(
    () => ({ campaignId, draft, scenes, modalOpen, dirty, invalid, offline }),
    [campaignId, draft, scenes, modalOpen, dirty, invalid, offline],
  );
  const mounted = useRef<typeof origin | null>(null);
  useLayoutEffect(() => {
    mounted.current = origin;
    return () => {
      mounted.current = null;
    };
  }, [origin]);

  useEffect(() => {
    if (offline) controller?.disconnected();
  }, [offline, controller]);

  useMediaComplete(campaignId, (result) => {
    if (!result.selected) return;
    // An unrelated import must not supersede an in-flight scene read.
    // Actual folder changes still invalidate its ticket through the watcher.
    if (staging.current) pendingMediaRefresh.current = true;
    else void refresh();
  });

  async function protect() {
    if (
      !mounted.current ||
      mounted.current.draft !== draft ||
      (mounted.current.modalOpen && !modalOpen) ||
      asking.current ||
      busy.current
    )
      return false;
    controls.loseCopy(scene);
    const answer = await ask({
      title: "Keep this live copy?",
      message:
        "No screen can confirm this draft is recoverable. Save a separate scene before leaving, or stay and keep editing.",
      save: true,
      copy: true,
    });
    if (answer !== "save") return false;
    return save(duplicate(scene, endOrder));
  }

  async function leave(
    reason: "navigate" | "enterLive" | "stage" = "navigate",
  ): Promise<boolean | Draft> {
    if (busy.current || asking.current || !mounted.current) return false;
    if (invalid) {
      setError(
        controls.captionProblem ||
          "Correct the layer dimensions or press Escape in the field before leaving.",
      );
      return false;
    }
    if (reason !== "enterLive") controller?.stopLive();
    if (reason === "stage") controller?.closePanel();
    if (!saved && lost === scene) return protect();
    if (liveOnly && controller) {
      const proof = receipt.current;
      const held = proof && (await controller.recoverable(proof));
      if (mounted.current?.draft !== draft || busy.current || asking.current)
        return false;
      if (!held || receipt.current !== proof || mounted.current.dirty)
        return protect();
    }
    if (!dirty) return true;
    const answer = await ask({
      title: "Unsaved scene",
      message:
        "Save changes to “" +
        (scene.name || "New scene") +
        "” before leaving this scene?",
      destructive: "Discard",
      save: true,
    });
    if (answer === "save")
      return save(conflict ? duplicate(scene, endOrder) : scene);
    return answer === "discard";
  }

  useLayoutEffect(() =>
    registerSceneGuard(
      async () => !modalOpen && !staging.current && !!(await leave()),
    ),
  );
  useEffect(() => {
    if (!dirty && !pending && !liveOnly && !modalOpen) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, pending, liveOnly, modalOpen]);

  // A successful save can replace the draft while the destination loads.
  // A new invalid field or a lost live copy still requires a fresh decision.
  function canReplace(active: typeof origin, decision: true | Draft) {
    return (
      !active.invalid &&
      !busy.current &&
      !asking.current &&
      (dirty || !active.dirty) &&
      (active.draft === draft || active.draft === decision)
    );
  }

  async function prepareLive(resetView: (incoming: Scene) => void) {
    if (mounted.current !== origin || modalOpen || offline) return;
    const decision = await leave("enterLive");
    if (!decision) return;
    return (incoming: Scene, proof?: ScreenReceipt) => {
      const active = mounted.current;
      if (!active || active.campaignId !== campaignId) return false;
      if (
        active.modalOpen ||
        active.offline ||
        staging.current ||
        !canReplace(active, decision)
      ) {
        setError("The draft changed while loading. Choose Edit live again.");
        return false;
      }

      // A save alone does not repaint the TV. Reuse a newer file revision
      // only if everything, including private notes and hidden layers, matches.
      const file =
        decision !== true && decision.scene.id === incoming.id
          ? decision.scene
          : active.scenes.find((s) => s.id === incoming.id);
      const matches =
        file &&
        file.revision !== incoming.revision &&
        sameLayout({ ...incoming, revision: file.revision }, file);
      open(matches ? file : incoming, "live", incoming, proof);
      resetView(incoming);
      return true;
    };
  }

  async function navigate(
    next: Scene,
    mode: "saved" | "new" | "encounter" = "saved",
  ) {
    if (staging.current) return false;
    // When leaving can lose a copy, the library row from before the prompt
    // is not proof that its destination still exists.
    if (mode === "saved" && next.id && (dirty || liveOnly || lost === scene))
      return !!(await stage(next.id));
    const decision = await leave();
    if (!decision) return false;
    const active = mounted.current;
    if (
      !active ||
      active.campaignId !== campaignId ||
      (active.modalOpen && !modalOpen) ||
      !canReplace(active, decision)
    )
      return false;
    open(next, mode);
    return true;
  }

  // Each cue is a new staging action, even if it references the same file.
  // A missing destination must never consume a discard decision.
  async function stage(id: string, valid?: (library: Library) => boolean) {
    if (busy.current || asking.current || staging.current) return false;
    if (offline) {
      setError("Reconnect to the host before loading another scene.");
      return false;
    }
    staging.current = true;
    setLoading(true);
    try {
      const decision = await leave("stage");
      if (!decision || !mounted.current) return false;
      // Choosing Save already refreshed the library. Discard and clean
      // navigation still need a new read before the draft can be replaced.
      const snapshot = readLibrary(decision === true ? "full" : "afterSave");
      const next = await snapshot.result;
      if (liveOnly && decision === true && controller) {
        if (
          !receipt.current ||
          !(await controller.recoverable(receipt.current))
        ) {
          await protect();
          return false;
        }
      }
      const active = mounted.current;
      if (!active || active.campaignId !== campaignId) return false;
      if (
        active.offline ||
        active.modalOpen ||
        !snapshot.current() ||
        !canReplace(active, decision)
      ) {
        setError(
          "The draft or connection changed. Your draft stays here. Select the scene again.",
        );
        return false;
      }
      snapshot.commit(next);
      const target = next.scenes.find((s) => s.id === id);
      if (!target) throw Error("This scene is missing. Your draft stays here.");
      if (valid && !valid(next))
        throw Error(
          "The playlist or beat changed. Check the cue and select it again.",
        );
      open(target, "saved");
      return target;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      staging.current = false;
      setLoading(false);
      if (pendingMediaRefresh.current) {
        pendingMediaRefresh.current = false;
        if (
          mounted.current?.campaignId === campaignId &&
          !mounted.current?.offline
        )
          void refresh();
      }
    }
  }

  async function remove() {
    if (!scene.id || conflict || invalid || busy.current || staging.current)
      return;
    const currentDraft = () =>
      mounted.current?.campaignId === campaignId &&
      mounted.current?.draft === draft &&
      !mounted.current.invalid &&
      !mounted.current.offline &&
      !busy.current;
    controller?.stopLive();
    const answer = await ask({
      title: "Delete scene?",
      message:
        "Move “" +
        scene.name +
        "” to Recently deleted? Screens showing this scene will clear only after the move succeeds.",
      destructive: "Delete scene",
    });
    if (answer !== "discard" || !currentDraft()) return;
    async function keep(title: string, read: () => Promise<Scene>) {
      if (!currentDraft()) return false;
      const choice = await ask({
        title,
        message:
          "Recently deleted preserves only the saved file. Keep this version as a separate scene?",
        save: true,
        copy: true,
        destructive: "Discard",
      });
      if (choice === "stay" || !currentDraft()) return false;
      if (choice === "discard") return true;
      const copy = await read();
      return currentDraft() && !!(await save(duplicate(copy, endOrder), true));
    }
    try {
      if (dirty && !(await keep("Unsaved private edits", async () => scene)))
        return;
      await controller?.poll();
      const state = controller?.state.getState();
      if (state?.status && (state.busy || state.uncertain))
        throw Error("Check the screens before deleting.");
      const { status } = state ?? {};
      const targets =
        status?.screens?.filter((s) => s.sceneId === scene.id) ?? [];
      // An emergency Blank may already have removed the variant between
      // opening the question and polling. The local draft can be its last copy.
      if (liveOnly) {
        const proof = receipt.current;
        const held =
          proof &&
          status &&
          hasLiveCopy({ ...status, screens: targets }, proof);
        if (!held && !(await keep("Keep this live copy?", async () => scene)))
          return;
      }
      const reviewed = new Set<string>();
      for (const display of targets) {
        if (display.display !== "showing" || display.phase !== "connected")
          throw Error("Wait for screen confirmation before deleting.");
        if (!display.variant || reviewed.has(display.variant)) continue;
        if (
          !controller ||
          !status ||
          !(await keep("Live copy on Screen " + display.target, () =>
            controller.live(status, display),
          ))
        )
          return;
        reviewed.add(display.variant);
      }
      if (!currentDraft()) return;
      const moved = await moveToTrash(targets, status?.epoch);
      if (moved) void controller?.poll();
      return moved;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  }

  return {
    ...controls,
    hasInitial: !!initial,
    modalOpen,
    prompt,
    navigate,
    stage,
    loading,
    prepareLive,
    protect,
    remove,
  };
}
