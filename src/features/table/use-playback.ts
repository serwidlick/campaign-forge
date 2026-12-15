import { useState } from "react";
import { useStore } from "zustand";
import type { PlaybackControl, ScreenSummary } from "@/lib/types";
import { errorMessage } from "@/lib/tauri";
import type { createScreenController } from "./screen-controller";
import { screenAudience } from "./screen-status";

export type Controller = ReturnType<typeof createScreenController>;
export type PlaybackOption = {
  key: string;
  label: string;
  group: ScreenSummary[];
};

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
  const { screens, targets } = screenAudience(status);
  const pending = screens.some((s) => s.pendingPlayback);
  const failed = screens.some(
    (s) =>
      s.playbackError ||
      s.playback?.interrupted ||
      s.playback?.status === "blocked",
  );
  const playing = screens.filter((s) => s.playback);
  const hasSpeakers = screens.some(
    (s) => s.calibration && s.mediaCapabilities?.audio,
  );
  const ids = Array.from(new Set(playing.map((s) => s.playback!.id)));
  // Every screen playing one playback, then each screen on its own.
  const options: PlaybackOption[] = ids.flatMap((id) => {
    const group = playing.filter((s) => s.playback!.id === id);
    const name = group[0]!.playback!.name;
    return [
      ...(group.length > 1
        ? [
            {
              key: id + "-group-" + group.map((s) => s.target).join("-"),
              label:
                name + " · Screens " + group.map((s) => s.target).join(", "),
              group,
            },
          ]
        : []),
      ...group.map((s) => ({
        key: id + "-" + s.target,
        label: name + " · Screen " + s.target,
        group: [s],
      })),
    ];
  });
  // One entry per playback, addressing every screen that plays it. The key
  // names the screens too, so a split or replaced group is a new choice.
  const scenes: PlaybackOption[] = ids.map((id) => {
    const group = playing.filter((s) => s.playback!.id === id);
    return {
      key: id + "-scene-" + group.map((s) => s.target).join("-"),
      label:
        group[0]!.playback!.name +
        (group.length > 1 ? " · Screens " : " · Screen ") +
        group.map((s) => s.target).join(", "),
      group,
    };
  });
  // Open on confirmed playback for the current selection. Mixed destinations
  // require an explicit choice, even when only one screen is playing audio.
  const blocked = switching || uncertain;
  const active =
    (!blocked &&
      options.find(
        (option) =>
          option.group.length === targets.length &&
          option.group.every((s, i) => s === targets[i]),
      )) ||
    undefined;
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
    targets,
    pending,
    failed,
    playing,
    hasSpeakers,
    options,
    scenes,
    active,
    blocked,
    notice,
    error,
    setError,
    sending,
    send,
  };
}

export type PlaybackSession = ReturnType<typeof usePlayback>;
