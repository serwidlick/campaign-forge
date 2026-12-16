import { useMemo, useState } from "react";
import { useStore } from "zustand";
import type { PlaybackControl, ScreenSummary } from "@/lib/types";
import { errorMessage } from "@/lib/tauri";
import type { createScreenController } from "./screen-controller";
import { pictureTargets } from "./now-playing-screens";
import { screenAudience } from "./screen-status";

export type Controller = ReturnType<typeof createScreenController>;
export type PlaybackOption = {
  key: string;
  label: string;
  group: ScreenSummary[];
};

function playbackChoices(screens: ScreenSummary[]) {
  const playing = screens.filter((s) => s.playback);
  const groups = new Map<string, ScreenSummary[]>();
  for (const screen of playing) {
    const id = screen.playback!.id;
    const group = groups.get(id);
    if (group) group.push(screen);
    else groups.set(id, [screen]);
  }
  const options: PlaybackOption[] = [];
  const scenes = Array.from(groups, ([id, group]) => {
    const playback = group[0]!.playback!;
    const { name, sceneId } = playback;
    const channels = group.map((s) => s.target);
    if (group.length > 1)
      options.push({
        key: id + "-group-" + channels.join("-"),
        label: name + " · Screens " + channels.join(", "),
        group,
      });
    for (const screen of group)
      options.push({
        key: id + "-" + screen.target,
        label: name + " · Screen " + screen.target,
        group: [screen],
      });

    // A change to either the picture audience or mixer invalidates the choice.
    const targets = pictureTargets(screens, id, sceneId);
    return {
      key: id + "-scene-" + channels.join("-") + "-on-" + targets.join("-"),
      label:
        name +
        (targets.length > 1 ? " · Screens " : " · Screen ") +
        targets.join(", "),
      group,
      playback,
      targets,
    };
  });
  return { playing, options, scenes };
}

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
  const { screens, targets, playing, options, scenes } = useMemo(() => {
    const audience = screenAudience(status);
    return { ...audience, ...playbackChoices(audience.screens) };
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
