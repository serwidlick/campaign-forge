import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import {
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
      item.kind === "map" &&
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

/**
 * Moving the map on the screens from Now playing. It is Edit live, started
 * by the GM's first pan, zoom or link: `editLive` returns the scene on the
 * screens with its proof, and every change is an `updateLive` frame that the
 * host renders through its public renderer and checks against that proof.
 * The preview follows the pointer at once and settles on the host's picture.
 * Scenes' own live session always wins: the map is view-only while it runs.
 */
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
  /** Scenes is editing live. Never run a second session or take it over. */
  const foreign = !!liveEdit && liveEdit.destination === undefined;
  // Stopped, lost or replaced: drop the local copy and show the host's.
  if (origin && !active && !starting) {
    setOrigin(undefined);
    setLocal(undefined);
    setMoving(false);
    const error = controller.state.getState().error;
    if (error) setProblem(error);
  }
  const scene = local ?? base;
  // Only moving the camera on an existing source can run ahead of the TV.
  // Following a map link still needs a fresh, approved picture.
  const reference = active ? liveEdit.confirmed : starting ? base : undefined;
  const cameraOnly =
    !!local &&
    !!reference &&
    local.items.every(
      (item, i) => item.sourceId === reference.items[i]?.sourceId,
    );
  const item =
    selected === null ? undefined : movableMap(scene, sources, selected);
  const targetKey = [...(targets ?? [])].sort((a, b) => a - b).join(",");

  // Release only this dialog's session: on close and when the screens it
  // addresses change. The screens keep what they show; nothing is reverted.
  useLayoutEffect(() => {
    const current = new AbortController();
    const movements = pending.current;
    lifetime.current = current;
    return () => {
      current.abort();
      start.current = null;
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
  }, [controller, targetKey, scope]);

  useLiveFrames(controller, active ? origin : undefined, local ?? none, moving);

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
      "The screens showing this scene changed. The map did not move.";
    const state = controller.state.getState();
    const seen = state.status;
    if (!seen || !targets?.length || state.uncertain || offline)
      return refuse(
        "The screens are not confirmed. Check them before moving the map.",
      );
    if (!base) return refuse(changed);
    if (state.liveEdit)
      return refuse(
        "A screen is being edited live in Scenes. Stop live there first.",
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
      return touched.size > 0;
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
        if (!pending.current.size && !link.current) return false;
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
    if (foreign || offline || !scene) return;
    // Pointer-down can select another map before React renders that choice.
    const target = movableMap(scene, sources, next.id);
    if (!target) return;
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
    // first, inside the live session, as Scenes does before a live swap.
    link.current = next;
    if (!(await ensure(signal)) || link.current !== next) return;
    const own = ownSession();
    if (!own) return;
    const layer = movableMap(own, sources, next.id);
    if (!layer) return;
    const current = () =>
      !signal.aborted && link.current === next && own === ownSession();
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
    apply(own, next);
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
    pendingCamera: cameraOnly && !samePicture(local, reference),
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
