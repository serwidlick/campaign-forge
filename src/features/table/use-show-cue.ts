import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { QueueEntry } from "@/features/scenes/cue-list";
import { SceneScreens } from "@/features/scenes/screen-context";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  sameTargets,
  stillPlaying,
  type CueAudience,
} from "./now-playing-screens";
import { presentCue, type Refusal } from "./present-cue";
import type { SceneTarget } from "./use-scene-target";

/** Track the live picture independently from the editor's private cue. */
export function useShowCue(live: SceneTarget) {
  const { controller, status } = live.playback;
  const offline = useContext(SceneScreens)?.offline;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [showing, setShowing] = useState<{
    entry: QueueEntry;
    from: SceneTarget;
  }>();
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
      : undefined;

  // Cancel an in-flight Show even when the user switches away and back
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

  async function show(entry: QueueEntry) {
    if (flight.current || entry.missing || !anchor) return;
    flight.current = true;
    setRefused(undefined);
    setShowing({ entry, from: live });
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

  // The controller can publish the new picture before presentCue returns
  // its receipt. Keep the outgoing controls for display only. The guards
  // above and all new commands still require the current live target.
  const outgoing =
    !target &&
    showing?.from.chosen === live.chosen &&
    showing.from.playback.status?.epoch === status?.epoch
      ? showing.from
      : undefined;
  return {
    /** The scene the play order is placed on. */
    sceneId: anchor?.sceneId ?? outgoing?.target?.sceneId,
    targets: anchor?.targets ?? outgoing?.target?.targets,
    /** The scene on those screens has no media, so nothing to mix. */
    silent: !!anchor && !target?.playback,
    /** The new target is selected on the next render. */
    following: !!following,
    showing: showing?.entry,
    outgoing,
    refused,
    dismiss: () => setRefused(undefined),
    show,
  };
}

export type ShowCue = ReturnType<typeof useShowCue>;
