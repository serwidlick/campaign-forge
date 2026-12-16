import { useContext, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { QueueEntry } from "@/features/scenes/cue-list";
import { SceneScreens } from "@/features/scenes/screen-context";
import type { ScreenStatus } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  replacementFor,
  sameTargets,
  stillPlaying,
  type CueAudience,
} from "./now-playing-screens";
import { presentCue, type Refusal } from "./present-cue";
import { screenAudience } from "./screen-status";
import type { SceneTarget } from "./use-scene-target";

/**
 * A scene with no audio or video has no playback, yet it is what the screens
 * show. It is the dialog's scene when every screen with a picture shows it;
 * screens showing different scenes are never guessed between.
 */
function pictureOnly(status: ScreenStatus | null): CueAudience | undefined {
  const showing = screenAudience(status).screens.filter(
    (s) => s.display === "showing" && s.sceneId,
  );
  const sceneId = showing[0]?.sceneId;
  if (
    !sceneId ||
    showing.some(
      (s) => s.sceneId !== sceneId || s.playback || s.pendingPlayback,
    )
  )
    return;
  return { sceneId, targets: showing.map((s) => s.target) };
}

/** Track the live picture independently from the editor's private cue. */
export function useShowCue(live: SceneTarget) {
  const { controller, status } = live.playback;
  const offline = useContext(SceneScreens)?.offline;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [showing, setShowing] = useState<QueueEntry>();
  const [refused, setRefused] = useState<Refusal & { entry: QueueEntry }>();
  const [shown, setShown] = useState<CueAudience & { from: string }>();
  const flight = useRef(false);
  const open = useRef(true);
  const selection = useRef(0);
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  // The same scene can still be playing while its next occurrence buffers.
  // Only the host's new playback ID can take over the mixer, and only if
  // the GM hasn't explicitly chosen a different group in the meantime.
  const following =
    (shown?.playback || shown?.presentationId) &&
    live.playback.scenes.find(
      (o) =>
        (shown.playback
          ? o.playback?.id === shown.playback
          : o.presentationId === shown.presentationId) &&
        (o.playback?.sceneId ?? o.sceneId) === shown.sceneId &&
        sameTargets(o.targets, shown.targets),
    );
  if (shown && shown.from !== live.chosen) {
    setShown(undefined);
  } else if (following) {
    setShown(undefined);
    live.follow(following.key);
  }

  const { target } = live;
  const anchor: CueAudience | undefined = target
    ? {
        playback: target.playback?.id,
        presentationId: target.presentationId,
        sceneId: target.playback?.sceneId ?? target.sceneId,
        targets: target.targets,
      }
    : shown && !shown.playback && stillPlaying(status, shown)
      ? shown
      : live.playback.scenes.length
        ? undefined
        : pictureOnly(status);

  // Cancel an in-flight review even when the user switches away and back
  // before a slow catalog read or save has completed.
  const choice = JSON.stringify([
    campaignId,
    offline,
    anchor?.sceneId,
    anchor?.playback,
    anchor?.presentationId,
    anchor?.targets,
  ]);
  useLayoutEffect(() => {
    selection.current++;
  }, [choice]);
  const preserved = useStore(controller.state, (s) => s.preserved);
  if (
    refused?.confirm &&
    (offline ||
      live.playback.blocked ||
      !anchor ||
      replacementFor({ status, preserved }, anchor.targets)?.key !==
        refused.confirm)
  )
    setRefused(undefined);

  async function show(entry: QueueEntry, replaceCopy = false) {
    if (flight.current || entry.missing || !anchor) return;
    if (replaceCopy && (!refused?.confirm || refused.entry !== entry)) return;
    flight.current = true;
    setRefused(undefined);
    setShowing(entry);
    // The flush before a preview blurs the focused control.
    const trigger = document.activeElement;
    try {
      const ticket = selection.current;
      const result = await presentCue({
        controller,
        entry,
        audience: anchor,
        current: () =>
          open.current &&
          !offline &&
          ticket === selection.current &&
          campaignId === useCampaignStore.getState().campaign?.id,
        approval: replaceCopy ? refused?.confirm : undefined,
      });
      if (!open.current) return;
      if ("shown" in result) setShown({ ...result.shown, from: live.chosen });
      else setRefused({ entry, ...result });
    } finally {
      flight.current = false;
      if (open.current) {
        setShowing(undefined);
        if (trigger instanceof HTMLElement && trigger.isConnected)
          requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
      }
    }
  }

  return {
    /** The scene the play order is placed on. */
    sceneId: anchor?.sceneId,
    targets: anchor?.targets,
    /** The scene on those screens has no media, so nothing to mix. */
    silent: !!anchor && !target?.playback,
    showing,
    refused,
    dismiss: () => setRefused(undefined),
    show,
  };
}

export type ShowCue = ReturnType<typeof useShowCue>;
