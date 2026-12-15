import { useEffect, useState } from "react";
import type { Scene } from "@/features/scenes/model";
import { sceneCommand } from "@/lib/tauri";
import type { ScreenStatus } from "@/lib/types";
import type { Controller } from "./use-playback";

export type LivePicture = { key: string; data: string; scene: Scene };

/**
 * What the players see now, live changes included: the scene on the first
 * of these screens, read back from the host (`readLive`, which changes
 * nothing), then rendered by the host's public renderer. It waits for the
 * screens to settle and for the controller to be idle, so it never holds up
 * a show, a live frame or Blank. It is kept in memory only while the dialog
 * is open; when it cannot be read the caller keeps the saved thumbnail.
 */
export function useLivePicture(
  controller: Controller,
  status: ScreenStatus | null,
  targets: number[] | undefined,
  paused: boolean,
) {
  const screens = (status?.screens ?? []).filter((s) =>
    targets?.includes(s.target),
  );
  // A new paint, pairing or display on any of these screens.
  const key = screens.length
    ? (status?.epoch ?? "") +
      "|" +
      screens
        .map((s) =>
          [s.target, s.revision, s.display, s.pairingRevision, s.variant].join(
            ":",
          ),
        )
        .join(",")
    : "";
  const first = screens[0]?.target;
  const [picture, setPicture] = useState<LivePicture>();
  useEffect(() => {
    if (!key || paused || first === undefined) return;
    let active = true;
    let timer = window.setTimeout(read, 300);
    async function read() {
      if (!active) return;
      const { status, busy, uncertain } = controller.state.getState();
      if (busy || uncertain || document.hidden) {
        timer = window.setTimeout(read, 600);
        return;
      }
      const screen = status?.screens?.find((s) => s.target === first);
      if (
        !status ||
        screen?.phase !== "connected" ||
        screen.display !== "showing"
      )
        return;
      try {
        const scene = await controller.live(status, screen);
        if (!active) return;
        const { data } = await sceneCommand<{ data: string }>({
          action: "render",
          scene,
        });
        if (active && data) setPicture({ key, data, scene });
      } catch {
        // An older or busy host, or a picture that is not a scene: the
        // caller keeps the saved thumbnail or the last picture read.
      }
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [controller, key, paused, first]);
  return {
    picture: key ? picture : undefined,
    /** The latest read matches what the screens show now. */
    current: !!key && picture?.key === key,
  };
}
