import { useLayoutEffect, useRef } from "react";
import type { createScreenController } from "@/features/table/screen-controller";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { describe, type Scene, type SceneItem, type Sources } from "./model";

// The host rechecks the rendered bytes independently. A failed local
// preflight must never mutate the draft, break the live link or send a box.
export function useLiveSources(
  controller: ReturnType<typeof createScreenController> | undefined,
  scene: Scene,
  sources: Sources,
  report: (message: string) => void,
  modal: unknown,
) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const ticket = useRef(0);
  useLayoutEffect(
    () => () => {
      ticket.current++;
    },
    [controller, campaignId, scene, sources, modal],
  );
  return async function check(next: SceneItem, apply: () => void) {
    const request = ++ticket.current;
    const live = controller?.state.getState().liveEdit;
    if (!live || next.hidden) return apply();
    const { warning, label } = describe(next, sources);
    if (warning)
      return report(
        label + " · " + warning + ". Stop live to prepare this privately.",
      );
    if (next.kind !== "text") {
      try {
        const page = await sceneCommand<{ wholeBody: boolean }>({
          action: "checkLayer",
          campaignId,
          item: next,
        });
        if (
          request !== ticket.current ||
          live.origin !== controller?.state.getState().liveEdit?.origin
        )
          return;
        if (page.wholeBody === true)
          return report(
            "This handout needs whole-body review. Stop live, then use Preview and Show.",
          );
        if (page.wholeBody !== false)
          return report(
            "The host could not check this layer. Stop live to prepare it privately.",
          );
      } catch (e) {
        if (request === ticket.current) report(errorMessage(e));
        return;
      }
    }
    apply();
  };
}
