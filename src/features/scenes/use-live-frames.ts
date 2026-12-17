import { useLayoutEffect } from "react";

import type { createScreenController } from "@/features/table/screen-controller";
import type { Scene } from "./model";

// Release sends a full frame even if the final pointer position equals the
// last motion sample. A pause while holding the pointer also settles. The
// controller rechecks the live origin and keeps only the newest queued job.
export function useLiveFrames(
  controller: ReturnType<typeof createScreenController>,
  origin: Scene | undefined,
  scene: Scene,
  moving: boolean,
  blocked = false,
) {
  useLayoutEffect(() => {
    if (!origin) return;
    if (blocked) {
      controller.cancelQueuedFrame(origin);
      return;
    }
    void controller.updateLive(origin, scene, moving);
    const settle = moving
      ? window.setTimeout(
          () => void controller.updateLive(origin, scene, false),
          160,
        )
      : undefined;
    return () => {
      if (settle !== undefined) window.clearTimeout(settle);
      controller.cancelQueuedFrame(origin);
    };
  }, [controller, origin, scene, moving, blocked]);
}
