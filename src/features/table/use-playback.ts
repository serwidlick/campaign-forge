import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import type { PlaybackControl, ScreenSummary } from "@/lib/types";
import { errorMessage } from "@/lib/tauri";
import type { createScreenController } from "./screen-controller";
import { presentationChoices } from "./now-playing-screens";
import { samePaint, screenAudience } from "./screen-status";

export type Controller = ReturnType<typeof createScreenController>;
type Change = {
  cmd: PlaybackControl;
  group: ScreenSummary[];
  slider?: string;
};

// Only adjacent values from the same slider may replace each other. A
// playlist jump also has a value, but is an explicit transport command.
function sliderKey(cmd: PlaybackControl, group: ScreenSummary[]) {
  if (cmd.op === "groupSeek" || (cmd.value == null && cmd.delayMs == null))
    return;
  return JSON.stringify([
    cmd.op,
    cmd.trackId,
    cmd.delayMs != null,
    group.map((s) => [
      s.target,
      s.pairingRevision,
      s.presentationId,
      s.playback?.id,
    ]),
  ]);
}

function samePlayback(a: ScreenSummary, b: ScreenSummary) {
  return (
    samePaint(a, b) &&
    a.presentationId === b.presentationId &&
    a.playback?.id === b.playback?.id
  );
}

// Follow exactly our own mixer sequence advance. Never rebase pending
// adjustments onto a new Show, a re-paired TV or another GM's change.
function advanceGroup(
  group: ScreenSummary[],
  applied: ScreenSummary[],
  screens: ScreenSummary[],
) {
  return group.map((before) => {
    const sent = applied.find((s) => s.target === before.target);
    const now = screens.find((s) => s.target === before.target);
    const seq = sent?.playback ? sent.playback.seq + 1 : before.playback?.seq;
    if (
      !now ||
      !samePlayback(before, now) ||
      now.playback?.seq !== seq ||
      (sent && !samePlayback(sent, now))
    )
      throw new Error(
        "The mix changed. Check the levels before adjusting again.",
      );
    return now;
  });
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
  const [sender, setSender] = useState<Controller>();
  const sending = sender === controller;
  const batch = useRef<{ queue: Change[]; done: Promise<boolean> } | null>(
    null,
  );
  useEffect(
    () => () => {
      batch.current = null;
    },
    [controller],
  );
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
  async function drain(first: Change, queue: Change[]) {
    if (!status) return false;
    let change = first;
    try {
      while (true) {
        const { cmd, group } = change;
        await controller.playback(
          status,
          group[0]!,
          cmd,
          group.length > 1 ? group : undefined,
        );
        if (batch.current?.queue !== queue) return false;
        if (!queue.length) return true;
        const latest = controller.state.getState();
        if (
          latest.uncertain ||
          latest.busy === "select" ||
          latest.status?.epoch !== status.epoch
        )
          throw new Error(
            "Playback unconfirmed. Check the screens before adjusting again.",
          );
        const { screens } = screenAudience(latest.status);
        for (const pending of queue) {
          pending.group = advanceGroup(pending.group, group, screens);
        }
        change = queue.shift()!;
      }
    } catch (e) {
      if (batch.current?.queue === queue)
        setError(
          errorMessage(e) +
            (queue.length ? " Pending mixer changes were cancelled." : ""),
        );
      return false;
    } finally {
      if (batch.current?.queue === queue) {
        batch.current = null;
        setSender(undefined);
      }
    }
  }
  function send(cmd: PlaybackControl, group: ScreenSummary[]) {
    if (!status || sending || blocked || !group.length)
      return Promise.resolve(false);
    const slider = sliderKey(cmd, group);
    // Disabling a focused range input drops keyboard focus. Keep adjusting
    // during a round trip, but still serialise commands for the host.
    if (!slider) setSender(controller);
    setError("");
    const change = { cmd, group, slider };
    if (batch.current) {
      const { queue, done } = batch.current;
      if (slider && slider === queue.at(-1)?.slider) queue.pop();
      queue.push(change);
      return done;
    }
    const queue: Change[] = [];
    const done = drain(change, queue);
    batch.current = { queue, done };
    return done;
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
