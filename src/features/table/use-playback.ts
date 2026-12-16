import { useMemo, useState } from "react";
import { useStore } from "zustand";
import type { PlaybackControl, ScreenSummary } from "@/lib/types";
import { errorMessage } from "@/lib/tauri";
import type { createScreenController } from "./screen-controller";
import { presentationChoices } from "./now-playing-screens";
import { screenAudience } from "./screen-status";

export type Controller = ReturnType<typeof createScreenController>;
/**
 * Which screens are playing what, and one ordered `send` for the playback
 * controls, shared by the Now playing button and its dialog.
 */
export function usePlayback(controller: Controller) {
  const status = useStore(controller.state, (s) => s.status);
  const uncertain = useStore(controller.state, (s) => s.uncertain);
  const switching = useStore(controller.state, (s) => s.busy === "select");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const { screens, playing, scenes } = useMemo(() => {
    const { screens } = screenAudience(status);
    return {
      screens,
      playing: screens.filter((s) => s.playback),
      scenes: presentationChoices(screens, status?.epoch),
    };
  }, [status]);
  const pending = screens.some((s) => s.pendingPlayback);
  const failed = screens.some(
    (s) =>
      s.playbackError ||
      s.playback?.interrupted ||
      s.playback?.status === "blocked",
  );
  const hasSpeakers = screens.some(
    (s) => s.calibration && s.mediaCapabilities?.audio,
  );
  const blocked = switching || uncertain;
  const notice = switching
    ? "Switching screens…"
    : uncertain
      ? "Playback unconfirmed. Waiting for the screens to reconnect."
      : "";
  async function send(cmd: PlaybackControl, group: ScreenSummary[]) {
    if (!status || sending || blocked) return;
    setSending(true);
    setError("");
    try {
      await controller.playback(
        status,
        group[0]!,
        cmd,
        group.length > 1 ? group : undefined,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }
  return {
    controller,
    status,
    screens,
    pending,
    failed,
    playing,
    hasSpeakers,
    scenes,
    blocked,
    notice,
    error,
    setError,
    sending,
    send,
  };
}

export type PlaybackSession = ReturnType<typeof usePlayback>;
