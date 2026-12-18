import { errorMessage } from "@/lib/tauri";
import type { PlaybackControl, ScreenStatus, ScreenSummary } from "@/lib/types";
import { watchdog, type ScreenSession } from "./screen-session";

export function createPlaybackControls({
  state,
  send,
  poll,
  startEmergency,
}: Pick<ScreenSession, "state" | "send" | "poll" | "startEmergency">) {
  // The transport is independent of the picture editor's busy/undo state.
  // Pairing, playback ID and sequence are checked again by the host.
  async function playback(
    seen: ScreenStatus,
    screen: ScreenSummary,
    command: PlaybackControl,
    group?: ScreenSummary[],
  ) {
    const { status, busy } = state.getState();
    if (status?.epoch !== seen.epoch) throw new Error("The table changed.");
    const { presentationId } = screen;
    if (
      command.op !== "calibrate" &&
      command.op !== "cancel" &&
      (!presentationId ||
        group?.some((s) => s.presentationId !== presentationId))
    )
      throw new Error("The presentation changed. Select its screens again.");
    // A slider blur or a delayed channel command can race a Show. The
    // outgoing ID stays current while the new presentation buffers.
    if (
      command.op !== "calibrate" &&
      command.op !== "cancel" &&
      (busy === "show" ||
        status.screens.some(
          (s) =>
            s.presentationId === presentationId &&
            (s.pendingPlayback || s.display === "sending"),
        ))
    )
      throw new Error("Wait for the screens to finish switching scenes.");
    const timer = watchdog();
    try {
      await timer.wait(
        send({
          action: "playback",
          epoch: seen.epoch,
          revision: screen.revision,
          target: group ? 0 : screen.target,
          // A TV can leave a shared picture without restarting its media.
          // Bind a single speaker as well as a complete presentation.
          presentationId,
          playback: {
            id: screen.playback?.id,
            seq: screen.playback?.seq,
            ...command,
            ...(group && {
              sequences: Object.fromEntries(
                group.map((s) => [s.target, s.playback!.seq]),
              ),
            }),
          },
        }),
      );
    } finally {
      timer.stop();
      await poll();
    }
  }

  async function stopAudio(seen: ScreenStatus) {
    if (state.getState().status?.epoch !== seen.epoch) return;
    if (typeof window !== "undefined")
      window.dispatchEvent(new Event("scene-audition"));
    const timer = watchdog();
    const finish = startEmergency(seen, "stopAudio");
    try {
      await timer.wait(
        send({ action: "stopAudio", epoch: seen.epoch, target: 0 }),
      );
      finish();
    } catch (err) {
      finish("Stop all audio unconfirmed. " + errorMessage(err));
    } finally {
      timer.stop();
      await poll();
    }
  }

  return { playback, stopAudio };
}
