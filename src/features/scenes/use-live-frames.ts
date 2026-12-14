import { useEffect } from "react";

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
) {
  useEffect(() => {
    if (!origin) return;
    void controller.updateLive(origin, scene, moving);
    if (!moving) return;
    const settle = window.setTimeout(
      () => void controller.updateLive(origin, scene, false),
      160,
    );
    return () => window.clearTimeout(settle);
  }, [controller, origin, scene, moving]);
}
