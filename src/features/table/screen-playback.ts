import { errorMessage } from "@/lib/tauri";
import type {
  Playback,
  PlaybackControl,
  PlaybackGroup,
  ScreenStatus,
  ScreenSummary,
} from "@/lib/types";
import { watchdog, type ScreenSession } from "./screen-session";

export function playlistPosition(mix: Playback, group?: PlaybackGroup) {
  const { positionMs, playlistDurationMs: duration } = group ?? mix;
  const repeat = group ? group.repeat : mix.repeatPlaylist;
  return repeat && duration ? positionMs % duration : positionMs;
}

export function createPlaybackControls({
  state,
  send,
  poll,
}: Pick<ScreenSession, "state" | "send" | "poll">) {
  // The transport is independent of the picture editor's busy/undo state.
  // Pairing, playback ID and sequence are checked again by the host.
  async function playback(
    seen: ScreenStatus,
    screen: ScreenSummary,
    command: PlaybackControl,
    group?: ScreenSummary[],
  ) {
    if (state.getState().status?.epoch !== seen.epoch)
      throw new Error("The table changed.");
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
          ...(screen.presentationId &&
            (!group ||
              group.every(
                (s) => s.presentationId === screen.presentationId,
              )) && {
              presentationId: screen.presentationId,
            }),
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
    if (typeof window !== "undefined")
      window.dispatchEvent(new Event("scene-audition"));
    const timer = watchdog();
    try {
      await timer.wait(
        send({ action: "stopAudio", epoch: seen.epoch, target: 0 }),
      );
    } catch (err) {
      state.setState({ error: "Stop unconfirmed. " + errorMessage(err) });
    } finally {
      timer.stop();
      await poll();
    }
  }

  return { playback, stopAudio };
}
