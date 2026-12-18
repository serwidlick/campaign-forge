import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import type { SceneStep } from "@/lib/types";
import {
  cameraOnly as isCameraOnly,
  catalog,
  describe,
  newScene,
  samePicture,
  type Scene,
  type SceneItem,
} from "@/features/scenes/model";
import { useLiveFrames } from "@/features/scenes/use-live-frames";
import { useSceneMap } from "@/features/scenes/use-scene-map";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  destinationFor,
  matchesTargets,
  screenNames,
} from "./now-playing-screens";
import { liveRestriction } from "./screen-status";
import type { Controller } from "./use-playback";

import { applyChange, type SceneChange } from "./scene-change";
type Approval = {
  proof: string;
  grant: NonNullable<ReturnType<Controller["state"]["getState"]>["liveEdit"]>;
};
type Input = SceneChange | { kind: "step"; step: SceneStep };
type Step = { change: Input; approval?: Approval; done?: () => void };
const none = newScene("blank", "");

/** The selected movable map, or the topmost eligible map on first open. */
export function movableMap(
  scene: Scene | undefined,
  sources: ReturnType<typeof catalog>,
  id?: string,
) {
  if (!scene) return;
  for (let index = scene.items.length - 1; index >= 0; index--) {
    const item = scene.items[index]!;
    if (
      (item.kind === "map" || item.kind === "battle") &&
      (id === undefined || item.id === id) &&
      !item.hidden &&
      !item.locked &&
      !describe(item, sources).warning
    )
      return item;
  }
}

// A gesture owns only the camera. Keep the host's frame, locks and metadata
// even when the preview at pointer-down came from a different revision.
function camera(item: SceneItem, next: SceneItem): SceneItem {
  return {
    ...item,
    sourceId: next.sourceId,
    ...(next.fit !== item.fit && { fit: next.fit }),
    view: next.view,
  };
}

const withCamera = (scene: Scene, next: SceneItem): Scene => ({
  ...scene,
  items: scene.items.map((i) => (i.id === next.id ? camera(i, next) : i)),
});

/** One picture session for the preview camera and Now playing controls. */
export function useLiveMap({
  controller,
  targets,
  base,
  offline,
  scope,
}: {
  controller: Controller;
  targets: number[] | undefined;
  /** The scene the players see now, from the live picture. */
  base: Scene | undefined;
  offline: boolean;
  /** Identity of the Show and paired TVs, independent of camera revisions. */
  scope?: string;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const elements = useCampaignStore((s) => s.elements);
  // Maps come from campaign pages; pictures are not moved here.
  const sources = useMemo(() => catalog(elements, []), [elements]);
  const liveEdit = useStore(controller.state, (s) => s.liveEdit);
  const [origin, setOrigin] = useState<Scene>();
  const [local, setLocal] = useState<Scene>();
  const [selected, setSelected] = useState<string | null>();
  const [moving, setMoving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string>();
  const start = useRef<Promise<boolean> | null>(null);
  // A slow editLive can span gestures on several maps. Keep the last camera
  // per layer, separately from the one link still awaiting a host check.
  const pending = useRef(new Map<string, SceneItem>());
  const link = useRef<SceneItem | null>(null);
  // A refusal holds for the rest of that drag or wheel turn.
  const refused = useRef(false);
  const lifetime = useRef<AbortController>(null);
  const acquired = useRef<Scene | undefined>(undefined);

  function ownSession() {
    const { liveEdit, status } = controller.state.getState();
    if (
      !status ||
      !targets ||
      liveEdit?.destination === undefined ||
      liveEdit.origin !== acquired.current
    )
      return;
    const recipients = status.screens?.filter(
      (s) =>
        s.phase === "connected" &&
        (liveEdit.destination === 0 || liveEdit.destination === s.target),
    );
    if (recipients && matchesTargets(recipients, targets))
      return liveEdit.origin;
  }

  const active = !!origin && liveEdit?.origin === origin;
  const foreign = !!liveEdit && liveEdit.destination === undefined;
  // Stopped, lost or replaced: drop the local copy and show the host's.
  if (origin && !active && !starting) {
    setOrigin(undefined);
    setLocal(undefined);
    setMoving(false);
    const error = controller.state.getState().error;
    if (error) setProblem(error);
  }
  const scene = local ?? (active ? liveEdit.confirmed : base);
  // Only moving the camera on an existing source can run ahead of the TV.
  // Following a map link still needs a fresh, approved picture.
  const reference = active ? liveEdit.confirmed : starting ? base : undefined;
  const cameraOnly = !!local && !!reference && isCameraOnly(reference, local);
  const item =
    selected === null ? undefined : movableMap(scene, sources, selected);
  const targetKey = [...(targets ?? [])].sort((a, b) => a - b).join(",");

  // Keep discrete button presses in order. The camera path may coalesce
  // motion, but must settle to a confirmed full frame before each step.
  const busy = useStore(controller.state, (state) => state.busy);
  // React can render an external controller receipt before it processes
  // setState from the preceding promise. Consume each head synchronously.
  const waiting = useRef<Step[]>([]);
  const [steps, setSteps] = useState<Step[]>([]);
  function replaceSteps(next: Step[]) {
    waiting.current = next;
    setSteps(next);
  }
  const executing = useRef(false);
  const requesting = useRef(false);
  const [applying, setApplying] = useState(false);
  const confirmed = active ? liveEdit.confirmed : base;
  const pendingCamera =
    !!local && !!reference && !samePicture(local, reference);

  // A rejected frame or a lost live grant ends the entire gesture.
  // Ignore subsequent samples until the GM starts a fresh one.
  useLayoutEffect(() => {
    if (acquired.current && liveEdit?.origin !== acquired.current) {
      acquired.current = undefined;
      refused.current = true;
      pending.current.clear();
      link.current = null;
    }
  }, [liveEdit]);

  // Retire old requests even if the same Show remains selected.
  useLayoutEffect(() => {
    if (offline) {
      link.current = null;
      pending.current.clear();
    }
  }, [offline]);

  function cancelSteps(message?: string) {
    replaceSteps([]);
    if (message) setProblem(message);
  }

  function submit(change: Input, approval?: Approval, done?: () => void) {
    const signal = lifetime.current?.signal;
    if (
      !signal ||
      signal.aborted ||
      offline ||
      !confirmed ||
      !controller.state.getState().status?.sceneControls
    )
      return;
    setProblem(undefined);
    link.current = null;
    requesting.current = true;
    replaceSteps([...waiting.current, { change, approval, done }]);
    void ensure(signal).then((ok) => {
      if (signal.aborted) return;
      requesting.current = false;
      if (!ok) cancelSteps();
    });
  }

  async function approve(change: SceneChange): Promise<Approval> {
    const signal = lifetime.current?.signal;
    const changed = new Error(
      "The picture changed. Check the screens and try again.",
    );
    if (
      !signal ||
      signal.aborted ||
      offline ||
      busy ||
      moving ||
      steps.length ||
      !confirmed
    )
      throw changed;
    link.current = null;
    requesting.current = true;
    try {
      if (!(await ensure(signal)) || signal.aborted) throw changed;
      const own = ownSession();
      const grant = controller.state.getState().liveEdit;
      if (!own || !grant || !samePicture(confirmed, grant.confirmed))
        throw changed;
      const next = applyChange(grant.confirmed, change);
      const proof = await controller.checkLiveChange(own, next);
      if (signal.aborted || own !== ownSession()) throw changed;
      return { proof, grant };
    } finally {
      requesting.current = false;
    }
  }

  const dispatchStep = useEffectEvent(() => {
    const signal = lifetime.current?.signal;
    const step = waiting.current[0];
    if (
      !step ||
      step !== steps[0] ||
      !signal ||
      signal.aborted ||
      executing.current ||
      starting ||
      moving
    )
      return;
    const current = controller.state.getState();
    if (current.busy === "updateLive") return;
    const own = ownSession();
    const grant = current.liveEdit;
    if (
      !own ||
      !grant ||
      offline ||
      current.uncertain ||
      current.busy ||
      !current.status?.sceneControls ||
      (step.approval && step.approval.grant !== grant)
    ) {
      cancelSteps(
        (current.error ?? "The screens changed.") +
          " Unsent changes were cancelled.",
      );
      return;
    }
    if (local && !samePicture(local, grant.confirmed)) {
      cancelSteps(
        current.error ?? "The camera did not settle. Check the screens.",
      );
      setLocal(undefined);
      return;
    }
    const { change } = step;
    const sceneStep = change.kind === "step" ? change.step : undefined;
    let next: Scene;
    try {
      // The host owns the running turn and calendar, outside the editable layout.
      next =
        change.kind === "step"
          ? grant.confirmed
          : applyChange(grant.confirmed, change);
    } catch (err) {
      cancelSteps(errorMessage(err));
      return;
    }
    setLocal(undefined);
    executing.current = true;
    setApplying(true);
    const send =
      !sceneStep && samePicture(next, grant.confirmed) && !step.approval
        ? Promise.resolve(true)
        : controller.updateLive(
            own,
            next,
            false,
            step.approval?.proof,
            sceneStep,
          );
    void send.then((ok) => {
      if (signal.aborted) return;
      executing.current = false;
      setApplying(false);
      if (ok && own === ownSession()) {
        step.done?.();
        replaceSteps(waiting.current.slice(1));
      } else {
        const message =
          controller.state.getState().error ??
          "Check the screens before trying again.";
        cancelSteps(
          message +
            (waiting.current.length > 1 ? " Remaining steps cancelled." : ""),
        );
      }
    });
  });

  // Let the camera's layout effect send its final full frame first. Only
  // dispatch after the controller has adopted that frame and its proof.
  useLayoutEffect(() => {
    if (!steps.length || moving || starting || busy) return;
    let current = true;
    queueMicrotask(() => {
      if (current) dispatchStep();
    });
    return () => {
      current = false;
    };
  }, [steps, moving, starting, liveEdit, busy, local, offline, scope]);

  // Release only this dialog's session: on close and when the screens it
  // addresses change. The screens keep what they show; nothing is reverted.
  useLayoutEffect(() => {
    const current = new AbortController();
    const movements = pending.current;
    lifetime.current = current;
    return () => {
      current.abort();
      start.current = null;
      executing.current = requesting.current = false;
      replaceSteps([]);
      setApplying(false);
      movements.clear();
      link.current = null;
      refused.current = false;
      setSelected(undefined);
      setStarting(false);
      setMoving(false);
      setLocal(undefined);
      setProblem(undefined);
      const own = acquired.current;
      acquired.current = undefined;
      if (own) controller.stopLive(own);
    };
  }, [controller, targetKey, scope, campaignId]);

  useLiveFrames(
    controller,
    active && local ? origin : undefined,
    local ?? none,
    moving,
  );

  function select(id?: string) {
    if (id !== undefined && !movableMap(scene, sources, id)) return;
    if (link.current?.id !== id) link.current = null;
    setSelected(id ?? null);
  }

  function refuse(reason: string) {
    refused.current = true;
    pending.current.clear();
    link.current = null;
    setProblem(reason);
    setLocal(undefined);
    setMoving(false);
    return false;
  }

  async function begin(signal: AbortSignal): Promise<boolean> {
    const changed =
      "The screens showing this scene changed. Check the picture and try again.";
    const state = controller.state.getState();
    const seen = state.status;
    if (!seen || !targets?.length || state.uncertain || offline)
      return refuse(
        "The screens are not confirmed. Check them before moving the map.",
      );
    if (!seen.sceneControls && requesting.current)
      return refuse("Update the host to use scene controls.");
    if (!base) return refuse(changed);
    if (state.liveEdit)
      return refuse(
        "Another screen operation is in progress. Try again in a moment.",
      );
    if (state.busy)
      return refuse("The screens are busy. Try again in a moment.");
    const destination = destinationFor(seen, targets);
    if (destination === undefined)
      return refuse(
        `The map moves on one screen or on every screen, and this scene is on ${screenNames(targets)} only. Open it in Scenes to move it there.`,
      );
    const restricted = liveRestriction({ ...seen, target: destination });
    if (restricted) return refuse(restricted);
    // samePicture compares visible pixels, so identical-looking maps may
    // still have swapped IDs or gained a lock since the preview was read.
    const validLayers = (live: Scene) => {
      const touched = new Set(pending.current.keys());
      if (link.current) touched.add(link.current.id);
      const before = base.items.filter((i) => !i.hidden);
      const after = live.items.filter((i) => !i.hidden);
      for (const id of touched) {
        const index = before.findIndex((i) => i.id === id);
        if (after[index]?.id !== id || !movableMap(live, sources, id))
          return false;
      }
      if (
        requesting.current &&
        JSON.stringify(live.items) !== JSON.stringify(base.items)
      )
        return false;
      return touched.size > 0 || requesting.current;
    };
    try {
      const live = await controller.startLive(
        seen,
        // The dialog can still show the previous picture while its refresh
        // loads. Never restore a layer another GM hid, locked or replaced.
        async () => (scene, receipt) =>
          !signal.aborted &&
          scene.id === base.id &&
          samePicture(scene, base) &&
          validLayers(scene) &&
          matchesTargets(receipt.targets, targets),
        undefined,
        { target: destination, signal },
      );
      if (signal.aborted) {
        if (live) controller.stopLive(live);
        return false;
      }
      if (!live) {
        if (!pending.current.size && !link.current && !requesting.current)
          return false;
        return refuse(changed);
      }
      acquired.current = live;
      setOrigin(live);
      let current = live;
      for (const next of pending.current.values())
        current = withCamera(current, next);
      pending.current.clear();
      setLocal(current);
      return true;
    } catch (err) {
      return !signal.aborted && refuse(errorMessage(err));
    }
  }

  /** The live session, started once however many changes are waiting. */
  function ensure(signal: AbortSignal) {
    if (ownSession()) return Promise.resolve(true);
    if (!start.current) {
      setStarting(true);
      start.current = begin(signal).finally(() => {
        if (signal.aborted) return;
        start.current = null;
        setStarting(false);
      });
    }
    return start.current;
  }

  function apply(from: Scene, next: SceneItem) {
    setLocal((current) => withCamera(current ?? from, next));
  }

  /** A pan, zoom or link. `continuing` is a later step of the same drag. */
  async function change(next: SceneItem, continuing = false) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    if (
      foreign ||
      offline ||
      !scene ||
      executing.current ||
      (steps.length && !continuing)
    )
      return;
    // Pointer-down can select another map before React renders that choice.
    const target = movableMap(scene, sources, next.id);
    if (!target) return;
    if (
      target.kind === "battle" &&
      !controller.state.getState().status?.sceneControls
    )
      return;
    if (continuing && refused.current) return;
    refused.current = false;
    setSelected(next.id);
    link.current = null;
    setProblem(undefined);
    if (next.sourceId === target.sourceId) {
      if (!ownSession()) pending.current.set(next.id, next);
      apply(scene, next);
      void ensure(signal);
      return;
    }
    // Following a link shows another map. The host checks that layer
    // first and validates the approved source again at dispatch.
    link.current = next;
    if (!(await ensure(signal)) || link.current !== next) return;
    const own = ownSession();
    if (!own) return;
    const grant = controller.state.getState().liveEdit;
    const layer = movableMap(grant?.confirmed, sources, next.id);
    if (!layer) return;
    const current = () =>
      !signal.aborted &&
      link.current === next &&
      own === ownSession() &&
      controller.state.getState().liveEdit === grant;
    const linked = camera(layer, next);
    const { label, warning } = describe(linked, sources);
    if (warning) return void setProblem(label + " · " + warning);
    try {
      const page = await sceneCommand<{ wholeBody: boolean }>({
        action: "checkLayer",
        campaignId,
        item: linked,
      });
      if (!current()) return;
      if (page.wholeBody !== false)
        return void setProblem(
          "The host could not check that map. Open it in Scenes to show it.",
        );
    } catch (err) {
      if (!current()) return;
      return void setProblem(errorMessage(err));
    }
    const latest = controller.state.getState().liveEdit;
    if (latest?.origin === own && !executing.current)
      apply(latest.confirmed, next);
  }

  const navigation = useSceneMap(
    scene ?? none,
    item?.id,
    true,
    sources,
    (next) => void change(next),
    () => setProblem("That place opens a page. Open it in Scenes to show it."),
    offline,
  );

  return {
    scene,
    cameraOnly,
    pendingCamera: cameraOnly && pendingCamera,
    approve,
    submit,
    confirmed,
    applying,
    queued: steps.length,
    hasPending(id: string, kind?: SceneStep["kind"]) {
      return steps.some(({ change }) =>
        change.kind === "step"
          ? change.step.id === id && (!kind || change.step.kind === kind)
          : !kind && change.id === id,
      );
    },
    // Show queued input immediately. A rejected command drops its remaining steps.
    progressValue(item: SceneItem) {
      const { value, total } = item.progress ?? { value: 0, total: 6 };
      return steps.reduce((n, { change }) => {
        if (change.kind !== "progress" || change.id !== item.id) return n;
        return change.step === "reset"
          ? 0
          : Math.max(0, Math.min(total, n + change.step));
      }, value);
    },
    unsettled: !!(busy || moving || starting || steps.length || pendingCamera),
    dismiss: () => setProblem(undefined),
    item,
    select,
    sources,
    navigation,
    starting,
    active,
    foreign,
    problem,
    moving,
    setMoving,
    change,
  };
}
