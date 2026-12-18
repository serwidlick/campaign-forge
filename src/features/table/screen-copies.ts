import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { watchdog, type ScreenSession } from "./screen-session";
import { hasLiveCopy, samePaint, type ScreenReceipt } from "./screen-status";

export function createLiveCopies(session: ScreenSession) {
  const { state, send } = session;

  // A cached poll can predate a blank on another GM. Read again without
  // taking over the current selection or cancelling an in-flight command.
  async function recoverable(receipt: ScreenReceipt) {
    const ticket = session.generation;
    function current() {
      const { status, uncertain, busy } = state.getState();
      return (
        ticket === session.generation &&
        !busy &&
        !uncertain &&
        !!status &&
        hasLiveCopy(status, receipt)
      );
    }
    const status = state.getState().status;
    if (!status || !current()) return false;
    const timer = watchdog();
    try {
      const fresh = await timer.wait(
        send({ action: "status", target: status.target }),
      );
      return current() && hasLiveCopy(fresh, receipt);
    } catch {
      return false;
    } finally {
      timer.stop();
    }
  }

  async function live(seen: ScreenStatus, screen: ScreenSummary) {
    const timer = watchdog();
    try {
      const reply = await timer.wait(
        send({
          action: "readLive",
          epoch: seen.epoch,
          target: screen.target,
          revision: screen.revision,
        }),
      );
      const latest = state.getState().status;
      if (
        !reply.live ||
        reply.epoch !== seen.epoch ||
        reply.target !== screen.target ||
        reply.revision !== screen.revision ||
        latest?.epoch !== seen.epoch ||
        !latest.screens?.some(
          (s) =>
            samePaint(s, screen) &&
            s.phase === "connected" &&
            s.display === "showing",
        )
      )
        throw new Error(
          "The live picture changed. Check the screen and try again.",
        );
      return reply.live;
    } finally {
      timer.stop();
    }
  }

  return { recoverable, live };
}
