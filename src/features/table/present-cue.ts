import { cueStillAvailable, type QueueEntry } from "@/features/scenes/cue-list";
import {
  hasSceneMedia,
  hasSceneOutput,
  type Library,
  type Scene,
} from "@/features/scenes/model";
import { quickShowRoute } from "@/features/scenes/playback-routing";
import { changesPreview } from "@/features/scenes/use-scene-preview";
import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import type { ElementSummary, ScreenSource, ScreenStatus } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { recordShownCue } from "@/stores/scene-queue-store";
import {
  replacementFor,
  screenNames,
  stillPlaying,
  type CueAudience,
} from "./now-playing-screens";
import { presentedMediaId } from "./screen-status";
import type { ShowScope } from "./screen-session";
import type { Controller } from "./use-playback";

export type Refusal = { reason: string; confirm?: string };

type Request = {
  controller: Controller;
  entry: QueueEntry;
  audience: CueAudience;
  /** The dialog is still open on its original campaign and audience. */
  current: () => boolean;
  approval?: string;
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

// Resolve a click once, including any consent to replace the last live copy.
// The returned key identifies exactly the screens and pictures reviewed.
function planShow({ controller, audience, entry, current, approval }: Request):
  | Refusal
  | {
      replacement: NonNullable<ReturnType<typeof replacementFor>>;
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
      reason: "A screen is being edited live in Scenes. Stop live there first.",
    };
  if (seen.busy)
    return { reason: "The screens are busy. Try again in a moment." };
  if (!current() || !stillPlaying(seen.status, audience))
    return screensChanged(name);

  const replacement = replacementFor(seen, targets);
  if (!replacement)
    return {
      reason: `Scenes shows a scene on one screen or on every screen, and this scene plays on ${screenNames(targets)} only. Open ${name} in Scenes to choose where it goes.`,
    };
  const { audience: group, copies, key } = replacement;
  if (approval && approval !== key) return screensChanged(name);
  if (group.some((s) => s.pendingPlayback))
    return {
      reason: "A screen is still switching scenes. Try again when it is ready.",
    };
  if (!group.every((s) => s.dimensions))
    return {
      reason:
        "A screen can only show text until it reconnects. Reconnect it to show pictures.",
    };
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

  return { replacement, mapEdit: seen.liveEdit?.origin };
}

async function previewAndShow(
  controller: Controller,
  source: ScreenSource,
  scope: ShowScope,
  available: () => boolean,
  name: string,
): Promise<ScreenStatus | Refusal> {
  const before = controller.state.getState();
  if (!before.status || before.busy || !scope.valid())
    return screensChanged(name);
  await controller.run(before.status, { action: "preview", source }, scope);
  const reviewed = controller.state.getState();
  if (!available()) return cueChanged;
  if (reviewed.preview?.source !== source)
    return { reason: reviewed.error ?? `${name} was not shown.` };
  if (reviewed.preview.wholeBody)
    return {
      reason:
        "A handout would show its whole body. Open it in Scenes and review the private preview before choosing Show.",
    };
  if (!reviewed.status || !scope.valid()) return screensChanged(name);
  const next = await controller.run(
    reviewed.status,
    { action: "show", fade: false },
    scope,
  );
  if (!next) {
    if (!available()) return cueChanged;
    return {
      reason:
        controller.state.getState().error ??
        `${name} was not shown. Check the screens before trying again.`,
    };
  }
  return next;
}

/** Present the saved cue through the normal host preview and Show commands.
 * A successful reply may still be buffering. Only the receiver's playback
 * ID can move the mixer and the queue to the new occurrence. */
export async function presentCue(
  request: Request,
): Promise<Refusal | { shown: CueAudience }> {
  const plan = planShow(request);
  if ("reason" in plan) return plan;
  const { controller, entry, audience, current, approval } = request;
  const { destination, audience: group, key } = plan.replacement;
  const { name } = entry;
  const { targets } = audience;
  const campaignId = useCampaignStore.getState().campaign?.id;
  function sameAudience() {
    const state = controller.state.getState();
    return (
      current() &&
      !state.uncertain &&
      !state.liveEdit &&
      stillPlaying(state.status, audience) &&
      replacementFor(state, targets)?.key === key
    );
  }
  // Only a map edit started by this dialog may be ended here.
  if (plan.mapEdit) {
    controller.stopLive(plan.mapEdit);
    if (controller.state.getState().uncertain) await controller.poll();
    if (!sameAudience()) return screensChanged(name);
  }

  let scene: Scene | undefined;
  let stale = false;
  let staleCue = false;
  let unlisten: (() => void) | undefined;
  let source: ScreenSource | undefined;
  try {
    // Subscribe before reading. A playlist save identifies only the folder,
    // and a linked beat need not appear in any layer of the scene.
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
    if (!current()) return screensChanged(name);
    const library = await sceneCommand<Library>({ action: "list", campaignId });
    scene = library.scenes.find((s) => s.id === entry.cue.sceneId);
    if (!scene)
      return { reason: `${name} is no longer saved. Nothing was shown.` };
    // Preview and Show each flush pending edits. Recheck linked beats only
    // when the campaign snapshot changes, but always honor file events.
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
    if (approval && scene.revision !== entry.scene?.revision)
      return {
        reason: `${name} changed. Choose Show again to review the replacement.`,
      };
    if (!hasSceneOutput(scene))
      return { reason: `${name} has no visible layers or audio to show.` };
    source = { scene };
    if (hasSceneMedia(scene)) {
      const routing = quickShowRoute(scene, group, library);
      if (!routing)
        return {
          reason: `${name} needs playback settings for these screens. Open it in Scenes to choose them.`,
        };
      source.routing = routing;
    }

    // The controller checks this again after each asynchronous save, just
    // before sending the command. Never reuse another request's preview.
    const scope = {
      target: destination,
      valid: () => !stale && sameAudience() && available(),
    };
    const next = await previewAndShow(
      controller,
      source,
      scope,
      available,
      name,
    );
    if ("reason" in next) return next;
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
    return { reason: errorMessage(err) };
  } finally {
    if (source) controller.dismissPreview(source);
    unlisten?.();
  }
}
