import type { CloseRequestedEvent } from "@tauri-apps/api/window";

import { flushPlayerEditors } from "@/features/player/player-saves";
import { leaveSceneEditor } from "@/features/scenes/leave";
import { stopMediaWorkForExit, mediaBusy } from "@/features/scenes/media-jobs";
import { plural } from "@/features/capture/capture-model";
import { confirmAction } from "@/lib/confirm";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";
import { flushCaptures, unsentCaptures } from "@/stores/capture-store";

/** Tauri waits for this callback before destroying the desktop window. */
export async function handleWindowClose(event: CloseRequestedEvent) {
  if (!(await readyToClose())) event.preventDefault();
}

/**
 * Saves what is still waiting, and asks about anything that can't be saved.
 * Everything that ends the app has to come through here first.
 */
export async function readyToClose(): Promise<boolean> {
  if (useCampaignStore.getState().backingUp) {
    useCampaignStore.setState({
      backupNotice: "Close the window after the backup finishes.",
    });
    return false;
  }
  // Cancellation may have to wait for a disk write. Keep the app usable
  // while it drains and check all edits (including new ones) afterwards.
  if (
    mediaBusy() &&
    (document.querySelector("dialog[open]") || !(await stopMediaWorkForExit()))
  )
    return false;
  // Fields such as tags and initiative commit their drafts on blur.
  const focused = document.activeElement;
  if (focused instanceof HTMLElement) focused.blur();
  if (!(await leaveSceneEditor())) return false;

  // Player notes and owned sheets save directly to the host.
  const saves = await Promise.allSettled([
    flushCampaignSaves(),
    flushPlayerEditors(),
    flushCaptures(),
  ]);
  const [campaign, player] = saves;
  const edits = [campaign, player].every(
    (save) => save.status === "fulfilled" && save.value,
  );
  const lines = unsentCaptures();
  return (
    !mediaBusy() &&
    !useCampaignStore.getState().backingUp &&
    ((edits && !lines) || (await confirmAction(closeWarning(edits, lines))))
  );
}

function closeWarning(edits: boolean, lines: number): string {
  if (!lines) return "Some edits could not be saved. Close and discard them?";
  const what = plural(
    lines,
    "captured line is not saved and exists",
    "captured lines are not saved and exist",
  );
  return `${edits ? "" : "Some edits could not be saved. "}${what} only in this window. Close and discard?`;
}
