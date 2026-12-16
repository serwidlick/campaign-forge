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

/** The topmost map the GM can move: visible, unlocked, with a public source. */
export function movableMap(
  scene: Scene | undefined,
  sources: ReturnType<typeof catalog>,
) {
  if (!scene) return;
  for (let index = scene.items.length - 1; index >= 0; index--) {
    const item = scene.items[index]!;
    if (
      item.kind === "map" &&
      !item.hidden &&
      !item.locked &&
      !describe(item, sources).warning
    )
      return item;
  }
}

const withItem = (scene: Scene, item: SceneItem): Scene => ({
  ...scene,
  items: scene.items.map((i) => (i.id === item.id ? item : i)),
});

/** This window's live session, if Now playing started it. */
function ownSession(controller: Controller) {
  const { liveEdit } = controller.state.getState();
  return liveEdit?.destination !== undefined ? liveEdit.origin : undefined;
}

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
}: {
  controller: Controller;
  targets: number[] | undefined;
  /** The scene the players see now, from the live picture. */
  base: Scene | undefined;
  offline: boolean;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const elements = useCampaignStore((s) => s.elements);
  // Maps come from campaign pages; pictures are not moved here.
  const sources = useMemo(() => catalog(elements, []), [elements]);
  const liveEdit = useStore(controller.state, (s) => s.liveEdit);
  const [origin, setOrigin] = useState<Scene>();
  const [local, setLocal] = useState<Scene>();
  const [moving, setMoving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string>();
  const start = useRef<Promise<boolean> | null>(null);
  // Only the latest gesture can move the map, including after a slow link check.
  const latest = useRef<SceneItem | null>(null);
  // A refusal holds for the rest of that drag or wheel turn.
  const refused = useRef(false);
  const lifetime = useRef<AbortController>(null);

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
  const item = movableMap(scene, sources);
  const targetKey = [...(targets ?? [])].sort((a, b) => a - b).join(",");

  // Release only this dialog's session: on close and when the screens it
  // addresses change. The screens keep what they show; nothing is reverted.
  useLayoutEffect(() => {
    const current = new AbortController();
    lifetime.current = current;
    return () => {
      current.abort();
      start.current = null;
      latest.current = null;
      setStarting(false);
      setMoving(false);
      setLocal(undefined);
      setProblem(undefined);
      const own = ownSession(controller);
      if (own) controller.stopLive(own);
    };
  }, [controller, targetKey]);

  useLiveFrames(controller, active ? origin : undefined, local ?? none, moving);

  function refuse(reason: string) {
    refused.current = true;
    latest.current = null;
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
    if (!base || !item) return refuse(changed);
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
    try {
      const live = await controller.startLive(
        seen,
        // The dialog can still show the previous picture while its refresh
        // loads. Never restore a layer another GM hid, locked or replaced.
        async () => (scene, receipt) =>
          !signal.aborted &&
          scene.id === base.id &&
          samePicture(scene, base) &&
          movableMap(scene, sources)?.id === item.id &&
          matchesTargets(receipt.targets, targets),
        undefined,
        { target: destination, signal },
      );
      if (signal.aborted) {
        if (live) controller.stopLive(live);
        return false;
      }
      if (!live) return refuse(changed);
      setOrigin(live);
      // Only carry over movement on the existing map. A link to another
      // map must finish its own layer check before it can be sent.
      const next = latest.current;
      setLocal(
        next && next.id === item.id && next.sourceId === item.sourceId
          ? withItem(live, next)
          : live,
      );
      return true;
    } catch (err) {
      return !signal.aborted && refuse(errorMessage(err));
    }
  }

  /** The live session, started once however many changes are waiting. */
  function ensure(signal: AbortSignal) {
    if (ownSession(controller)) return Promise.resolve(true);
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
    setLocal((current) => withItem(current ?? from, next));
  }

  /** A pan, zoom or link. `continuing` is a later step of the same drag. */
  async function change(next: SceneItem, continuing = false) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    if (foreign || offline || !scene || !item || next.id !== item.id) return;
    if (continuing && refused.current) return;
    refused.current = false;
    latest.current = next;
    setProblem(undefined);
    if (next.sourceId === item.sourceId) {
      apply(scene, next);
      void ensure(signal);
      return;
    }
    // Following a link shows another map. The host checks that layer
    // first, inside the live session, as Scenes does before a live swap.
    if (!(await ensure(signal)) || latest.current !== next) return;
    const own = ownSession(controller);
    if (!own) return;
    const current = () =>
      !signal.aborted &&
      latest.current === next &&
      own === ownSession(controller);
    const { label, warning } = describe(next, sources);
    if (warning) return void setProblem(label + " · " + warning);
    try {
      const page = await sceneCommand<{ wholeBody: boolean }>({
        action: "checkLayer",
        campaignId,
        item: next,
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
    item,
    source: item && describe(item, sources).source,
    navigation,
    /** The map shown here differs from the last picture read back. */
    local: !!local,
    active,
    starting,
    foreign,
    problem,
    moving,
    setMoving,
    change,
    dismiss: () => setProblem(undefined),
  };
}

export type LiveMap = ReturnType<typeof useLiveMap>;
