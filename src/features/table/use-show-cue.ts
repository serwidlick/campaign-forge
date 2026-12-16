import { useContext, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { cueStillAvailable } from "@/features/scenes/cue-list";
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
import { recordShownCue, type QueueEntry } from "@/stores/scene-queue-store";
import {
  replacementFor,
  sameTargets,
  screenNames,
} from "./now-playing-screens";
import { presentedMediaId, screenAudience } from "./screen-status";
import type { SceneTarget } from "./use-scene-target";

export { screenNames };

/** The screens a show goes to, and what they were playing when chosen. */
type Anchor = { playback?: string; sceneId?: string; targets: number[] };

/** Why a show did not happen. `confirm` asks before replacing a live copy. */
type Refusal = { reason: string; confirm?: string };

/** The screens still playing what the anchor was playing. */
function groupOf(status: ScreenStatus | null, anchor: Anchor) {
  return screenAudience(status)
    .screens.filter((s) =>
      anchor.playback
        ? s.playback?.id === anchor.playback
        : !s.playback &&
          s.sceneId === anchor.sceneId &&
          s.display === "showing",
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
  const [shown, setShown] = useState<Anchor & { from: string }>();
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
    shown?.playback &&
    live.playback.scenes.find(
      (o) =>
        o.group[0]!.playback!.id === shown.playback &&
        o.group[0]!.playback!.sceneId === shown.sceneId &&
        sameTargets(
          o.group.map((s) => s.target),
          shown.targets,
        ),
    );
  if (shown && shown.from !== live.chosen) {
    setShown(undefined);
  } else if (following) {
    setShown(undefined);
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
    : shown &&
        !shown.playback &&
        sameTargets(groupOf(status, shown), shown.targets)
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

  async function present(
    entry: QueueEntry,
    anchor: Anchor,
    approval?: string,
  ): Promise<Refusal | string | undefined> {
    const ticket = selection.current;
    const name = entry.name;
    const changed = `The screens playing this scene changed. ${name} was not shown.`;
    const ready = () => {
      const { status, busy, uncertain, liveEdit } = controller.state.getState();
      if (!status || offline || uncertain)
        return "The screens are not confirmed. Check them before showing a scene.";
      // A map moved from this dialog is its own session, ended below.
      if (liveEdit && liveEdit.destination === undefined)
        return "A screen is being edited live in Scenes. Stop live there first.";
      if (busy) return "The screens are busy. Try again in a moment.";
      if (
        ticket !== selection.current ||
        !sameTargets(groupOf(status, anchor), anchor.targets)
      )
        return changed;
    };
    const first = ready();
    if (first) return first;
    const seen = controller.state.getState();
    // Scenes presents to one screen or to all of them.
    const replacement = replacementFor(seen, anchor.targets);
    if (!replacement)
      return `Scenes shows a scene on one screen or on every screen, and this scene plays on ${screenNames(anchor.targets)} only. Open ${name} in Scenes to choose where it goes.`;
    const { destination, audience: group, copies, key } = replacement;
    if (approval && approval !== key) return changed;
    if (group.some((s) => s.pendingPlayback))
      return "A screen is still switching scenes. Try again when it is ready.";
    if (!group.every((s) => s.dimensions))
      return "A screen can only show text until it reconnects. Reconnect it to show pictures.";
    // As Scenes warns before replacing the last live copy, ask first.
    if (copies.length && !approval)
      return {
        confirm: key,
        reason:
          copies
            .map(
              (copy) =>
                `${screenNames([copy.target])} shows an unsaved live copy of “${copy.title}”.`,
            )
            .join(" ") +
          ` Showing ${name} replaces ${copies.length === 1 ? "it" : "them"}.`,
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
    const cueChanged =
      "The playlist or linked beat may have changed. Nothing was shown. Reopen Now playing and check the cue.";
    let scene: Scene | undefined;
    let stale = false;
    let staleCue = false;
    let unlisten: (() => void) | undefined;
    let source: ScreenSource | undefined;
    try {
      let library: Library;
      try {
        // Start observing before reading the library. Playlist saves identify
        // the folder, not the record, and a linked beat need not be a layer.
        unlisten = await storage.onFilesChanged((changes) => {
          if (
            (entry.playlistId && changes.scenesChanged) ||
            (entry.cue.sessionId &&
              changes.elementIds.includes(entry.cue.sessionId))
          )
            staleCue = true;
          if (
            scene
              ? changesPreview(changes, scene)
              : changes.listChanged || changes.campaignChanged
          )
            stale = true;
        });
        library = await sceneCommand<Library>({ action: "list", campaignId });
      } catch (err) {
        return errorMessage(err);
      }
      scene = library.scenes.find((s) => s.id === entry.cue.sceneId);
      if (!scene) return `${name} is no longer saved. Nothing was shown.`;
      const available = () =>
        !staleCue &&
        cueStillAvailable(entry, library, useCampaignStore.getState().elements);
      if (!available()) return cueChanged;
      if (approval && scene.revision !== entry.scene?.revision)
        return `${name} changed. Choose Show again to review the replacement.`;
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
      const scope = {
        target: destination,
        valid: () => {
          const current = controller.state.getState();
          return (
            open.current &&
            ticket === selection.current &&
            !stale &&
            !current.uncertain &&
            available() &&
            sameTargets(groupOf(current.status, anchor), anchor.targets) &&
            replacementFor(current, anchor.targets)?.key === key
          );
        },
      };
      const before = ready();
      if (before || !scope.valid()) return before ?? changed;
      const current = controller.state.getState().status!;
      source = { scene, ...(routing && { routing }) };
      await controller.run(current, { action: "preview", source }, scope);
      const reviewed = controller.state.getState();
      if (!available()) return cueChanged;
      if (reviewed.preview?.source !== source)
        return reviewed.error ?? `${name} was not shown.`;
      if (!reviewed.status || !scope.valid()) return changed;
      // Show from Scenes with its fade left off, as Scenes sends it.
      const next = await controller.run(
        reviewed.status,
        {
          action: "show",
          fade: false,
        },
        scope,
      );
      if (!next) {
        if (!available()) return cueChanged;
        return (
          controller.state.getState().error ??
          `${name} was not shown. Check the screens before trying again.`
        );
      }
      if (campaignId !== useCampaignStore.getState().campaign?.id) return;
      recordShownCue(entry, anchor.targets, next);
      if (open.current) {
        const recipient = next.screens?.find(
          (s) => s.target === anchor.targets[0],
        );
        setShown({
          sceneId: scene.id,
          targets: anchor.targets,
          playback: recipient && presentedMediaId(recipient),
          from: live.chosen,
        });
      }
    } finally {
      // A refused or abandoned preview must not stay approved.
      if (source) controller.dismissPreview(source);
      unlisten?.();
    }
  }

  async function show(entry: QueueEntry, replaceCopy = false) {
    if (flight.current || entry.missing || !anchor) return;
    if (replaceCopy && (!refused?.confirm || refused.entry !== entry)) return;
    flight.current = true;
    setRefused(undefined);
    setShowing(entry);
    // The flush before a preview blurs the focused control.
    const trigger = document.activeElement;
    try {
      const result = await present(
        entry,
        anchor,
        replaceCopy ? refused?.confirm : undefined,
      );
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
