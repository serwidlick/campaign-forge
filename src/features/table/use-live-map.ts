import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  catalog,
  describe,
  newScene,
  type Scene,
  type SceneItem,
} from "@/features/scenes/model";
import { useLiveFrames } from "@/features/scenes/use-live-frames";
import { useSceneMap } from "@/features/scenes/use-scene-map";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  destinationFor,
  nowPlayingSessions,
  sameTargets,
  screenNames,
} from "./now-playing-screens";
import { liveRestriction, screenAudience } from "./screen-status";
import type { Controller } from "./use-playback";

const none = newScene("blank", "");

/** The topmost map the GM can move: visible, unlocked, with a public source. */
export function movableMap(
  scene: Scene | undefined,
  sources: ReturnType<typeof catalog>,
) {
  return scene?.items
    .filter(
      (i) =>
        i.kind === "map" &&
        !i.hidden &&
        !i.locked &&
        !describe(i, sources).warning,
    )
    .at(-1);
}

const withItem = (scene: Scene, item: SceneItem): Scene => ({
  ...scene,
  items: scene.items.map((i) => (i.id === item.id ? item : i)),
});

/** This window's live session, if Now playing started it. */
function ownSession(controller: Controller) {
  const origin = controller.state.getState().liveEdit?.origin;
  return origin && nowPlayingSessions.has(origin) ? origin : undefined;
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
  const pending = useRef<SceneItem | null>(null);
  // A refusal holds for the rest of that drag or wheel turn.
  const refused = useRef(false);
  const alive = useRef(true);

  const active = !!origin && liveEdit?.origin === origin;
  /** Scenes is editing live. Never run a second session or take it over. */
  const foreign = !!liveEdit && !nowPlayingSessions.has(liveEdit.origin);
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
  const targetKey = targets?.join(",") ?? "";

  // Release only this dialog's session: on close and when the screens it
  // addresses change. The screens keep what they show; nothing is reverted.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      const own = ownSession(controller);
      if (own) controller.stopLive(own);
    };
  }, [controller, targetKey]);

  useLiveFrames(controller, active ? origin : undefined, local ?? none, moving);

  function refuse(reason: string) {
    refused.current = true;
    if (alive.current) {
      pending.current = null;
      setProblem(reason);
      setLocal(undefined);
      setMoving(false);
    }
    return false;
  }

  async function begin(): Promise<boolean> {
    const changed =
      "The screens showing this scene changed. The map did not move.";
    const state = controller.state.getState();
    const seen = state.status;
    if (!seen || !targets?.length || state.uncertain || offline)
      return refuse(
        "The screens are not confirmed. Check them before moving the map.",
      );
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
    let current = seen;
    if (destination !== (seen.target ?? 1)) {
      await controller.select(seen, destination);
      const after = controller.state.getState().status;
      if (!after || (after.target ?? 1) !== destination) return refuse(changed);
      current = after;
    }
    if (
      !alive.current ||
      !sameTargets(
        screenAudience(current).targets.map((s) => s.target),
        targets,
      )
    )
      return refuse(changed);
    try {
      const live = await controller.startLive(current, async () => (scene) => {
        if (!alive.current) return false;
        nowPlayingSessions.add(scene);
        return true;
      });
      if (!live)
        return refuse(
          "The screens changed before the map could move. Try again.",
        );
      if (!alive.current) {
        controller.stopLive(live);
        return false;
      }
      setOrigin(live);
      const next = pending.current;
      setLocal(
        next && live.items.some((i) => i.id === next.id)
          ? withItem(live, next)
          : live,
      );
      return true;
    } catch (err) {
      return refuse(errorMessage(err));
    }
  }

  /** The live session, started once however many changes are waiting. */
  function ensure() {
    if (ownSession(controller)) return Promise.resolve(true);
    if (!start.current) {
      setStarting(true);
      start.current = begin().finally(() => {
        start.current = null;
        if (alive.current) setStarting(false);
      });
    }
    return start.current;
  }

  function apply(from: Scene, next: SceneItem) {
    pending.current = next;
    setLocal((current) => withItem(current ?? from, next));
  }

  /** A pan, zoom or link. `continuing` is a later step of the same drag. */
  async function change(next: SceneItem, continuing = false) {
    if (foreign || offline || !scene || !item || next.id !== item.id) return;
    if (continuing && refused.current) return;
    refused.current = false;
    setProblem(undefined);
    if (next.sourceId === item.sourceId) {
      apply(scene, next);
      void ensure();
      return;
    }
    // Following a link shows another map. The host checks that layer
    // first, inside the live session, as Scenes does before a live swap.
    if (!(await ensure())) return;
    const { label, warning } = describe(next, sources);
    if (warning) return void setProblem(label + " · " + warning);
    try {
      const page = await sceneCommand<{ wholeBody: boolean }>({
        action: "checkLayer",
        campaignId,
        item: next,
      });
      if (page.wholeBody !== false)
        return void setProblem(
          "The host could not check that map. Open it in Scenes to show it.",
        );
    } catch (err) {
      return void setProblem(errorMessage(err));
    }
    const own = ownSession(controller);
    if (alive.current && own) apply(own, next);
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
