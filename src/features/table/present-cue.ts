import { cueStillAvailable, type QueueEntry } from "@/features/scenes/cue-list";
import {
  hasSceneMedia,
  hasSceneOutput,
  type Scene,
} from "@/features/scenes/model";
import { quickShowRoute } from "@/features/scenes/playback-routing";
import { changesPreview } from "@/features/scenes/use-scene-preview";
import { readSceneLibrary } from "@/features/scenes/library/read-library";
import { errorMessage, storage } from "@/lib/tauri";
import type { ElementSummary, ScreenSource, ScreenStatus } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { recordShownCue } from "@/stores/scene-queue-store";
import {
  screenNames,
  pendingSwitch,
  switchLoss,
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
      supersedePlaybackId?: string;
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
  const pending = pendingSwitch(seen.status, targets);
  if (group.some((s) => s.pendingPlayback)) {
    if (!pending)
      return {
        reason:
          "The pending switch has different screens. Check the destinations or cancel that switch first.",
      };
    if (!seen.status.supersedePlayback)
      return {
        reason:
          "Update the host or cancel the pending switch before showing another scene.",
      };
  }
  if (!group.every((s) => s.dimensions))
    return {
      reason:
        "A screen can only show text until it reconnects. Reconnect it to show pictures.",
    };
  return {
    snapshot,
    mapEdit: seen.liveEdit?.origin,
    supersedePlaybackId: pending?.id,
  };
}

/** Validate the saved occurrence in the background, then send it to the
 * same audience using the host's approval. */
export async function presentCue(
  request: Request,
): Promise<Refusal | { shown: CueAudience }> {
  const plan = planShow(request);
  if ("reason" in plan) return plan;
  const { controller, entry, audience, current, pendingRoll } = request;
  const { destination, audience: group, key } = plan.snapshot;
  const { name } = entry;
  const { targets } = audience;
  const campaignId = useCampaignStore.getState().campaign?.id;
  const { mapEdit, supersedePlaybackId } = plan;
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
      (!supersedePlaybackId ||
        (!!status.supersedePlayback &&
          pendingSwitch(status, targets)?.id === supersedePlaybackId)) &&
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
    // Preview binds the proposal without cancelling it. Only the host's
    // validated Show may replace the exact same pending audience.
    const source: ScreenSource = {
      scene,
      ...(supersedePlaybackId && { supersedePlaybackId }),
    };
    if (hasSceneMedia(scene)) {
      const routing = quickShowRoute(scene, group, library);
      if (!routing)
        return {
          reason: `${name} needs playback settings for these screens. Open it in Scenes to choose them.`,
        };
      source.routing = routing;
    }

    const valid = (reply?: ScreenStatus) => {
      if (!available()) staleCue = true;
      return !staleCue && !stale && sameAudience(reply);
    };
    if (!valid()) return screensChanged(name);
    const approval = await controller.inspect(
      before,
      source,
      destination,
      valid,
    );
    if (!valid()) return available() ? screensChanged(name) : cueChanged;
    // A selected layer may come from a private page. A whole-body handout
    // can also include GM notes if the page has no public section.
    if (approval.wholeBody)
      return {
        reason: `${name} includes a whole handout. Open in Scenes to check the full text before showing it.`,
      };
    const state = controller.state.getState();
    if (!state.status || state.busy) return screensChanged(name);
    const next = await controller.run(
      state.status,
      { action: "show", fade: false },
      {
        target: destination,
        valid,
        approval: { source, proof: approval.proof },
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
