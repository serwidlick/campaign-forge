import type { CloseRequestedEvent } from "@tauri-apps/api/window";

import { flushPlayerEditors } from "@/features/player/player-saves";
import { leaveSceneEditor } from "@/features/scenes/leave";
import { flushCampaignSaves, useCampaignStore } from "@/stores/campaign-store";

/** Tauri waits for this callback before destroying the desktop window. */
export async function handleWindowClose(event: CloseRequestedEvent) {
  if (useCampaignStore.getState().backingUp) {
    event.preventDefault();
    useCampaignStore.setState({
      backupNotice: "Close the window after the backup finishes.",
    });
    return;
  }
  // Fields such as tags and initiative commit their drafts on blur.
  const focused = document.activeElement;
  if (focused instanceof HTMLElement) focused.blur();
  if (!(await leaveSceneEditor())) {
    event.preventDefault();
    return;
  }

  // Player notes and owned sheets save directly to the host.
  const saves = await Promise.allSettled([
    flushCampaignSaves(),
    flushPlayerEditors(),
  ]);
  if (saves.every((save) => save.status === "fulfilled" && save.value)) return;
  if (!window.confirm("Some edits could not be saved. Close and discard them?"))
    event.preventDefault();
}
