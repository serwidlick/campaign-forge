import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { createScreenController } from "@/features/table/screen-controller";
import { errorMessage, sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { checkLayers, needsLayout } from "./scene-checks";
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
  const [checkingMap, setCheckingMap] = useState<SceneItem>();
  const cancelCheck = useCallback(() => {
    ticket.current++;
    setCheckingMap(undefined);
  }, []);
  useLayoutEffect(
    () => cancelCheck,
    [controller, campaignId, scene, sources, modal, cancelCheck],
  );
  async function checkSource(next: SceneItem, apply: () => void) {
    const request = ++ticket.current;
    setCheckingMap(undefined);
    const live = controller?.state.getState().liveEdit;
    if (!live || next.hidden) return apply();
    const { warning, label } = describe(next, sources);
    if (warning)
      return report(
        label + " · " + warning + ". Stop live to prepare this privately.",
      );
    if (needsLayout(next)) {
      if (!campaignId || !controller?.state.getState().status?.sceneChecks)
        return report("Update the host before adding this layer live.");
      try {
        const result = await checkLayers(campaignId, scene.canvas, [next]);
        if (
          request !== ticket.current ||
          live.origin !== controller.state.getState().liveEdit?.origin
        )
          return;
        if (result.issues.length) return report(result.issues[0]!.message);
        if (result.layouts[0]?.wholeBody)
          return report(
            "This handout needs whole-body review. Stop live, then use Preview and Show.",
          );
      } catch (e) {
        if (request === ticket.current) report(errorMessage(e));
        return;
      }
    } else if (next.kind !== "text") {
      try {
        // Keep rapid checkbox changes cumulative while the host checks
        // the latest selection. The scene itself stays unchanged until then.
        if (next.kind === "map") setCheckingMap(next);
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
      } finally {
        if (request === ticket.current) setCheckingMap(undefined);
      }
    }
    apply();
  }
  return { checkSource, checkingMap, cancelCheck };
}
