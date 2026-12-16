import { useEffect, useState } from "react";
import { visibleVideos, type Scene } from "@/features/scenes/model";
import { sceneCommand } from "@/lib/tauri";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import type { Controller } from "./use-playback";

export type LivePicture = {
  scene: Scene;
  src: string;
  poster?: string;
};

const png = (data: string) => "data:image/png;base64," + data;

async function readFrame(
  controller: Controller,
  status: ScreenStatus,
  screen: ScreenSummary,
  sceneId: string,
) {
  const { scene, frame } = await controller.readPicture(status, screen);
  if (scene.id !== sceneId) return;
  // Older hosts return only the layout. They can render a still, but
  // rendering a moving scene gives us only its transparent foreground.
  if (!frame && visibleVideos(scene).length) return;
  const { data } =
    frame ??
    (await sceneCommand<{ data: string }>({ action: "render", scene }));
  if (!data) return;
  const src = png(data);
  // Keep the last frame visible until its replacement can be painted.
  const image = new Image();
  image.src = src;
  await image.decode();
  return { scene, src, poster: frame?.poster && png(frame.poster) };
}

function paintKey(status: ScreenStatus | null, screen?: ScreenSummary) {
  return screen?.phase === "connected" && screen.display === "showing"
    ? JSON.stringify([
        status?.epoch,
        screen.target,
        screen.pairingRevision,
        screen.presentationId,
        screen.revision,
      ])
    : "";
}

/** The dialog is keyed by presentation. Follow one representative TV, so
 * an acknowledgement from another TV never reloads this picture. */
export function useLivePicture(
  controller: Controller,
  status: ScreenStatus | null,
  screen: ScreenSummary | undefined,
  sceneId: string,
  paused: boolean,
) {
  const target = screen?.target;
  const key = paintKey(status, screen);
  const [picture, setPicture] = useState<LivePicture & { key: string }>();
  const [failed, setFailed] = useState("");
  const loaded = picture?.key;
  useEffect(() => {
    if (!key || paused || key === loaded) return;
    let active = true;
    let attempts = 0;
    let timer = window.setTimeout(read, 0);
    async function read() {
      const { status, busy, uncertain } = controller.state.getState();
      const screen = status?.screens?.find((s) => s.target === target);
      if (!active || !status || !screen || paintKey(status, screen) !== key)
        return;
      if (busy || uncertain || document.hidden) {
        timer = window.setTimeout(read, 350);
        return;
      }
      try {
        const next = await readFrame(controller, status, screen, sceneId);
        if (!active) return;
        if (next) {
          setPicture({ ...next, key });
          setFailed("");
          return;
        }
      } catch {
        // A host may still be finishing a redraw. Retry only this paint.
        if (!active) return;
        if (++attempts < 3) {
          timer = window.setTimeout(read, 500 * attempts);
          if (loaded) return;
        }
      }
      setFailed(key);
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [controller, key, loaded, paused, target, sceneId]);
  const visible = key || screen?.display === "sending";
  const unavailable = !!key && failed === key;
  return {
    picture: visible ? picture : undefined,
    fallback: unavailable && !picture,
    stale: unavailable && !!picture,
  };
}
