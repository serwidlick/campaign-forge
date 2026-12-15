import { useContext, useEffect, useRef, useState } from "react";
import {
  hasSceneOutput,
  type Library,
  type Scene,
} from "@/features/scenes/model";
import {
  playbackOptions,
  singleScreenRoute,
} from "@/features/scenes/playback-routing";
import { SceneScreens } from "@/features/scenes/screen-context";
import { changesPreview } from "@/features/scenes/use-scene-preview";
import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import type { PlaybackRouting, ScreenSource, ScreenStatus } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import {
  useRunSessionStore,
  type QueueEntry,
} from "@/stores/run-session-store";
import {
  destinationFor,
  nowPlayingSessions,
  sameTargets,
  screenNames,
} from "./now-playing-screens";
import { lastLiveCopies, screenAudience } from "./screen-status";
import type { SceneTarget } from "./use-scene-target";

export { screenNames };

/** The screens a show goes to, and what they were playing when chosen. */
type Anchor = { playback?: string; sceneId?: string; targets: number[] };

/** Why a show did not happen. `confirm` asks before replacing a live copy. */
type Refusal = { reason: string; confirm?: boolean };

/** The screens still playing what the anchor was playing. */
function groupOf(status: ScreenStatus | null, anchor: Anchor) {
  return screenAudience(status)
    .screens.filter((s) =>
      anchor.playback
        ? s.playback?.id === anchor.playback
        : s.sceneId === anchor.sceneId && s.display === "showing",
    )
    .map((s) => s.target);
}

/**
 * A scene with no audio or video has no playback, yet it is what the screens
 * show. It is the dialog's scene when every screen with a picture shows it;
 * screens showing different scenes are never guessed between.
 */
function pictureOnly(status: ScreenStatus | null): Anchor | undefined {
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

/**
 * Previous, Next and the play order rows put a saved scene on the screens
 * playing the dialog's scene. They take Scenes' own path: the controller's
 * preview, so the host renders and redacts it and issues its proof, then
 * the controller's show with that proof. The GM's click is the approval.
 * Anything Scenes would ask the GM about first is refused here instead, and
 * nothing is sent; the GM can open the cue in Scenes from the refusal.
 */
export function useShowCue(live: SceneTarget) {
  const { controller, status } = live.playback;
  const offline = useContext(SceneScreens)?.offline;
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const [showing, setShowing] = useState<QueueEntry>();
  const [refused, setRefused] = useState<Refusal & { entry: QueueEntry }>();
  const [shown, setShown] = useState<
    Anchor & { sceneId: string; followed: boolean }
  >();
  const flight = useRef(false);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  // Follow the scene just shown once its playback reaches those screens.
  const following =
    shown &&
    !shown.followed &&
    live.playback.scenes.find(
      (o) =>
        o.group[0]!.playback!.sceneId === shown.sceneId &&
        sameTargets(
          o.group.map((s) => s.target),
          shown.targets,
        ),
    );
  if (following) {
    setShown({ ...shown, followed: true });
    live.follow(following.key);
  }
  const playing = live.target?.group[0]!.playback;
  // A scene without media has no playback. It still anchors the play order
  // while it stays on the screens it was shown on.
  const anchor: Anchor | undefined = playing
    ? {
        playback: playing.id,
        sceneId: playing.sceneId,
        targets: live.target!.group.map((s) => s.target),
      }
    : shown && sameTargets(groupOf(status, shown), shown.targets)
      ? shown
      : live.playback.scenes.length
        ? undefined
        : pictureOnly(status);

  async function present(
    entry: QueueEntry,
    anchor: Anchor,
    replaceCopy: boolean,
  ): Promise<Refusal | string | undefined> {
    const name = entry.name;
    const changed = `The screens playing this scene changed. ${name} was not shown.`;
    const ready = () => {
      const { status, busy, uncertain, liveEdit } = controller.state.getState();
      if (!status || offline || uncertain)
        return "The screens are not confirmed. Check them before showing a scene.";
      // A map moved from this dialog is its own session, ended below.
      if (liveEdit && !nowPlayingSessions.has(liveEdit.origin))
        return "A screen is being edited live in Scenes. Stop live there first.";
      if (busy) return "The screens are busy. Try again in a moment.";
      if (!sameTargets(groupOf(status, anchor), anchor.targets)) return changed;
    };
    const first = ready();
    if (first) return first;
    const seen = controller.state.getState();
    const { screens } = screenAudience(seen.status);
    const group = screens.filter((s) => anchor.targets.includes(s.target));
    // Scenes presents to one screen or to all of them.
    const destination = destinationFor(seen.status!, anchor.targets);
    if (destination === undefined)
      return `Scenes shows a scene on one screen or on every screen, and this scene plays on ${screenNames(anchor.targets)} only. Open ${name} in Scenes to choose where it goes.`;
    if (group.some((s) => s.pendingPlayback))
      return "A screen is still switching scenes. Try again when it is ready.";
    if (!group.every((s) => s.dimensions))
      return "A screen can only show text until it reconnects. Reconnect it to show pictures.";
    const copy = lastLiveCopies({ ...seen.status!, target: destination }).find(
      (s) => !s.variant || !seen.preserved.includes(s.variant),
    );
    // As Scenes warns before replacing the last live copy, ask first.
    if (copy && !replaceCopy)
      return {
        confirm: true,
        reason: `${screenNames([copy.target])} shows an unsaved live copy of “${copy.title}”. Showing ${name} replaces it.`,
      };

    // A show replaces the picture of the dialog's own live session anyway.
    const own = controller.state.getState().liveEdit?.origin;
    if (own) {
      controller.stopLive(own);
      if (controller.state.getState().uncertain) await controller.poll();
      const after = ready();
      if (after) return after;
    }

    // Read the saved scene as it is now, never a draft. Any change to it or
    // to what it shows before the show is sent cancels the show.
    let scene: Scene | undefined;
    let stale = false;
    const unlisten = storage.onFilesChanged((changes) => {
      if (
        scene
          ? changesPreview(changes, scene)
          : changes.listChanged || changes.campaignChanged
      )
        stale = true;
    });
    let source: ScreenSource | undefined;
    try {
      let library: Library;
      try {
        library = await sceneCommand<Library>({ action: "list", campaignId });
      } catch (err) {
        return errorMessage(err);
      }
      scene = library.scenes.find((s) => s.id === entry.cue.sceneId);
      if (!scene) return `${name} is no longer saved. Nothing was shown.`;
      if (!hasSceneOutput(scene))
        return `${name} has no visible layers or audio to show.`;
      // Audio goes where Scenes would send it without asking. Anything that
      // needs the playback settings form is chosen in Scenes.
      let routing: PlaybackRouting | undefined;
      if (scene.tracks?.some((t) => !t.video?.hidden)) {
        const plain = { poster: false, audioTarget: 0, tracks: {} };
        const options = playbackOptions(scene, group, plain, library);
        routing =
          destination !== 0
            ? singleScreenRoute(scene, group[0]!, undefined, library)
            : options.unavailable.length || options.missingCopy
              ? undefined
              : plain;
        if (!routing)
          return `${name} needs playback settings for these screens. Open it in Scenes to choose them.`;
      }
      if (!open.current) return;
      const before = ready();
      if (before || stale) return before ?? changed;
      if (destination !== (controller.state.getState().status!.target ?? 1)) {
        await controller.select(
          controller.state.getState().status!,
          destination,
        );
        const after = controller.state.getState().status;
        if ((after?.target ?? 1) !== destination) return changed;
      }
      const current = controller.state.getState().status!;
      const check = ready();
      if (check || stale || !open.current) return check ?? changed;
      if (
        !sameTargets(
          screenAudience(current).targets.map((s) => s.target),
          anchor.targets,
        )
      )
        return changed;
      source = { scene, ...(routing && { routing }) };
      await controller.run(current, { action: "preview", source });
      const reviewed = controller.state.getState();
      if (reviewed.preview?.source !== source)
        return reviewed.error ?? `${name} was not shown.`;
      if (!open.current) return;
      if (
        stale ||
        !reviewed.status ||
        !sameTargets(groupOf(reviewed.status, anchor), anchor.targets) ||
        !sameTargets(
          screenAudience(reviewed.status).targets.map((s) => s.target),
          anchor.targets,
        )
      )
        return changed;
      // Show from Scenes with its fade left off, as Scenes sends it.
      const next = await controller.run(reviewed.status, {
        action: "show",
        fade: false,
      });
      source = undefined;
      if (!next)
        return (
          controller.state.getState().error ??
          `${name} was not shown. Check the screens before trying again.`
        );
      useRunSessionStore.getState().set({ occurrence: entry.cue.id });
      if (open.current)
        setShown({
          sceneId: scene.id,
          targets: anchor.targets,
          followed: false,
        });
    } finally {
      // A refused or abandoned preview must not stay approved.
      if (source) controller.dismissPreview(source);
      void unlisten.then((stop) => stop());
    }
  }

  async function show(entry: QueueEntry, replaceCopy = false) {
    if (flight.current || entry.missing || !anchor) return;
    flight.current = true;
    setRefused(undefined);
    setShowing(entry);
    // The flush before a preview blurs the focused control.
    const trigger = document.activeElement;
    try {
      const result = await present(entry, anchor, replaceCopy);
      if (result && open.current)
        setRefused({
          entry,
          ...(typeof result === "string" ? { reason: result } : result),
        });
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
    silent: !!anchor && !playing,
    showing,
    refused,
    dismiss: () => setRefused(undefined),
    show,
  };
}

export type ShowCue = ReturnType<typeof useShowCue>;
