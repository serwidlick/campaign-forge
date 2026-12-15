import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { inTauri } from "@/lib/platform";
import type { YouTubeImportRequest } from "@/lib/tauri";
import {
  clearMediaResult,
  importMedia,
  mediaBusy,
  useMediaWork,
} from "./media-jobs";

export function useMediaImport(campaignId: string, enabled: boolean) {
  const dropZone = useRef<HTMLElement | null>(null);
  const [hover, setHover] = useState(false);
  const busy = useMediaWork(mediaBusy);
  const result = useMediaWork((s) =>
    s.campaignId === campaignId ? s.result : undefined,
  );

  async function start(
    selection?: string[] | YouTubeImportRequest,
    relinkId?: string,
  ) {
    if (enabled)
      return (await importMedia(campaignId, selection, relinkId))?.selected;
  }

  const drop = useEffectEvent((paths: string[]) => void start(paths));
  useLayoutEffect(() => {
    if (!enabled || !inTauri) return;
    let disposed = false;
    const unlisten = getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave" || mediaBusy()) {
          setHover(false);
          return;
        }
        // Native drops are window-wide and use physical pixels. Ignore
        // adjacent scene panels and anything covering the drop target.
        // The zone can be a whole modal dialog, whose backdrop hit-tests as
        // the dialog itself. Accept only points inside its box.
        const x = payload.position.x / window.devicePixelRatio;
        const y = payload.position.y / window.devicePixelRatio;
        const zone = dropZone.current;
        const box = zone?.getBoundingClientRect();
        const inside =
          !!zone?.contains(document.elementFromPoint(x, y)) &&
          !!box &&
          x >= box.left &&
          x <= box.right &&
          y >= box.top &&
          y <= box.bottom;
        setHover(inside && payload.type !== "drop");
        if (inside && payload.type === "drop") drop(payload.paths);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      void unlisten.then((stop) => stop?.());
    };
  }, [enabled]);

  return {
    // The element that accepts dropped files, given its node.
    setDropZone: (node: HTMLElement | null) => {
      dropZone.current = node;
    },
    hover,
    busy,
    result,
    start,
    clear: clearMediaResult,
  };
}
