import { cueStillAvailable, type QueueEntry } from "@/features/scenes/cue-list";
import {
  hasSceneMedia,
  hasSceneOutput,
  type Library,
  type Scene,
} from "@/features/scenes/model";
import {
  needsRouteReview,
  quickShowRoute,
} from "@/features/scenes/playback-routing";
import { changesPreview } from "@/features/scenes/use-scene-preview";
import { readSceneLibrary } from "@/features/scenes/library/read-library";
import { errorMessage, storage } from "@/lib/tauri";
import type {
  ElementSummary,
  ScreenSource,
  ScreenStatus,
  ScreenSummary,
  PlaybackRouting,
} from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { recordShownCue } from "@/stores/scene-queue-store";
import {
  screenNames,
  switchLoss,
  clocksAtRisk,
  showSnapshot,
  stillPlaying,
  type CueAudience,
} from "./now-playing-screens";
import { presentedMediaId } from "./screen-status";
import type { Controller } from "./use-playback";

export type Refusal = { reason: string };

type Request = {
  controller: Controller;
  entry: QueueEntry;
  audience: CueAudience;
  /** The dialog is still open on its original campaign and audience. */
  current: () => boolean;
  pendingRoll: () => string | undefined;
  inspect: boolean;
  review: (preview: CueReview) => Promise<Decision>;
};

const cueChanged = {
  reason:
    "The playlist or linked beat may have changed. Nothing was shown. Reopen Now playing and check the cue.",
};

function screensChanged(name: string): Refusal {
  return {
    reason: `The screens playing this scene changed. ${name} was not shown.`,
  };
}

function planShow({ controller, audience, entry, current }: Request):
  | Refusal
  | {
      snapshot: NonNullable<ReturnType<typeof showSnapshot>>;
      mapEdit?: Scene;
    } {
  const { name } = entry;
  const { targets } = audience;
  const seen = controller.state.getState();
  if (!seen.status || seen.uncertain)
    return {
      reason:
        "The screens are not confirmed. Check them before showing a scene.",
    };
  if (seen.liveEdit && seen.liveEdit.destination === undefined)
    return {
      reason: "Wait for the current picture change to finish, then try again.",
    };
  if (seen.busy)
    return { reason: "The screens are busy. Try again in a moment." };
  if (!current() || !stillPlaying(seen.status, audience))
    return screensChanged(name);

  const snapshot = showSnapshot(seen.status, targets);
  if (!snapshot)
    return {
      reason: `Scenes shows a scene on one screen or on every screen, and this scene plays on ${screenNames(targets)} only. Open ${name} in Scenes to choose where it goes.`,
    };
  const { audience: group } = snapshot;
  if (!seen.status.sceneControls && group.some((s) => s.countdowns?.length))
    return {
      reason: "Update the host to check the clocks before switching scenes.",
    };
  if (group.some((s) => s.pendingPlayback))
    return {
      reason: "A screen is still switching scenes. Try again when it is ready.",
    };
  if (!group.every((s) => s.dimensions))
    return {
      reason:
        "A screen can only show text until it reconnects. Reconnect it to show pictures.",
    };
  return { snapshot, mapEdit: seen.liveEdit?.origin };
}

export type CueReview = {
  scene: Scene;
  library: Library;
  preview: NonNullable<ScreenStatus["preview"]>;
  targets: ScreenSummary[];
  routing?: PlaybackRouting;
  routeChange: boolean;
  copies: ScreenSummary[];
  pendingRoll: boolean;
  resetting: boolean;
  valid: () => boolean;
};

export type Decision = "cancel" | "refresh" | "show";

/** Inspect a saved occurrence without taking the editor's preview slot.
 * Both quick Show and deliberate review use that exact approval. */
export async function presentCue(
  request: Request,
): Promise<
  Refusal | { shown: CueAudience } | { decision: "cancel" | "refresh" }
> {
  const plan = planShow(request);
  if ("reason" in plan) return plan;
  const { controller, entry, audience, current, pendingRoll } = request;
  const { destination, audience: group, key } = plan.snapshot;
  const { name } = entry;
  const { targets } = audience;
  const campaignId = useCampaignStore.getState().campaign?.id;
  const { mapEdit } = plan;
  const before = controller.state.getState().status!;
  const loss = switchLoss(before, destination, pendingRoll())!;
  function sameAudience(reply?: ScreenStatus) {
    const state = controller.state.getState();
    const status = reply ?? state.status;
    return (
      current() &&
      !!status &&
      !state.uncertain &&
      (!state.liveEdit || state.liveEdit.origin === mapEdit) &&
      stillPlaying(status, audience) &&
      showSnapshot(status, targets)?.key === key &&
      switchLoss(status, destination, pendingRoll())?.key === loss.key
    );
  }

  let scene: Scene | undefined;
  let stale = false;
  let staleCue = false;
  let unlisten: (() => void) | undefined;
  try {
    // A linked beat need not appear in any layer of the scene. A scene
    // library event can replace a scene even in the default play order.
    unlisten = await storage.onFilesChanged((changes) => {
      if (
        changes.scenesChanged ||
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
    if (!current()) return screensChanged(name);
    const library = await readSceneLibrary(campaignId);
    scene = library.scenes.find((s) => s.id === entry.cue.sceneId);
    if (!scene)
      return { reason: `${name} is no longer saved. Nothing was shown.` };
    if (entry.scene?.revision !== scene.revision) return cueChanged;
    let checked: ElementSummary[] | undefined;
    function available() {
      if (staleCue) return false;
      const { elements } = useCampaignStore.getState();
      if (checked === elements) return true;
      if (!cueStillAvailable(entry, library, elements)) return false;
      checked = elements;
      return true;
    }
    if (!available()) return cueChanged;
    if (!hasSceneOutput(scene))
      return { reason: `${name} has no visible layers or audio to show.` };
    const source: ScreenSource = { scene };
    let routeChange = false;
    if (hasSceneMedia(scene)) {
      const routing = quickShowRoute(scene, group, library);
      if (!routing)
        return {
          reason: `${name} needs playback settings for these screens. Open it in Scenes to choose them.`,
        };
      source.routing = routing;
      routeChange = needsRouteReview(scene, group, routing);
    }

    const valid = (reply?: ScreenStatus) =>
      !stale && sameAudience(reply) && available();
    if (!valid()) return screensChanged(name);
    const preview = await controller.inspect(
      before,
      source,
      destination,
      valid,
    );
    if (!valid()) return available() ? screensChanged(name) : cueChanged;
    const copies = loss.copies.filter(
      (s) => !controller.isSaved(s.variant!, library.scenes),
    );
    const resetting =
      clocksAtRisk(group, controller.hostNow(before.epoch)).length > 0;
    if (
      request.inspect ||
      routeChange ||
      preview.reviewRequired ||
      preview.wholeBody ||
      copies.length ||
      loss.pending ||
      resetting
    ) {
      if (!preview.data)
        return {
          reason: preview.wholeBody
            ? "Review the whole handout privately in Scenes before choosing Show."
            : "The host did not return a private picture. Preview in Scenes before choosing Show.",
        };
      const decision = await request.review({
        scene,
        library,
        preview,
        targets: group,
        routing: source.routing,
        routeChange,
        copies,
        pendingRoll: loss.pending,
        resetting,
        valid,
      });
      if (decision !== "show") return { decision };
    }
    if (!valid()) return available() ? screensChanged(name) : cueChanged;
    const state = controller.state.getState();
    if (!state.status || state.busy) return screensChanged(name);
    const next = await controller.run(
      state.status,
      { action: "show", fade: false },
      {
        target: destination,
        valid,
        approval: { source, proof: preview.proof },
      },
    );
    if (!next) {
      if (!available()) return cueChanged;
      return {
        reason:
          controller.state.getState().error ??
          `${name} was not shown. Check the screens before trying again.`,
      };
    }
    if (campaignId !== useCampaignStore.getState().campaign?.id)
      return screensChanged(name);
    recordShownCue(entry, targets, next);
    const recipient = next.screens?.find((s) => s.target === targets[0]);
    return {
      shown: {
        sceneId: scene.id,
        targets,
        playback: recipient && presentedMediaId(recipient),
        ...(recipient?.presentationId &&
          !recipient.pendingPlayback && {
            presentationId: recipient.presentationId,
          }),
      },
    };
  } catch (err) {
    if (staleCue) return cueChanged;
    if (!sameAudience() || errorMessage(err).startsWith("The screens changed."))
      return screensChanged(name);
    return { reason: errorMessage(err) };
  } finally {
    unlisten?.();
  }
}
