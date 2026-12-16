import { errorMessage } from "@/lib/tauri";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { watchdog, type ScreenSession } from "./screen-session";
import {
  hasLiveCopy,
  samePaint,
  sameRevision,
  type ScreenReceipt,
} from "./screen-status";

export function createLiveCopies(
  session: ScreenSession,
  invalidate: () => void,
) {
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
    if (!current()) return false;
    const timer = watchdog();
    try {
      const fresh = await timer.wait(
        send({ action: "status", target: state.getState().status?.target }),
      );
      return current() && hasLiveCopy(fresh, receipt);
    } catch {
      return false;
    } finally {
      timer.stop();
    }
  }

  async function read(
    seen: ScreenStatus,
    screen: ScreenSummary,
    includeFrame = false,
  ) {
    const timer = watchdog();
    try {
      const reply = await timer.wait(
        send({
          // Old hosts have only a combined read/edit command. Ignore every
          // returned proof on that path and never bind it to the editor.
          ...(screen.liveEligibility === undefined
            ? { action: "editLive" as const }
            : {
                action: "readLive" as const,
                ...(includeFrame && { includeFrame }),
              }),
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
      return { scene: reply.live, frame: reply.liveFrame };
    } finally {
      timer.stop();
    }
  }

  async function live(seen: ScreenStatus, screen: ScreenSummary) {
    return (await read(seen, screen)).scene;
  }

  function readPicture(seen: ScreenStatus, screen: ScreenSummary) {
    return read(seen, screen, true);
  }

  // The scene editor and screen controls can both replace this frame.
  // Hold their shared command guard through the read AND the disk write.
  async function preserve(
    seen: ScreenStatus,
    screen: ScreenSummary,
    save: (scene: NonNullable<ScreenStatus["live"]>) => Promise<boolean>,
  ) {
    const { status, busy, uncertain } = state.getState();
    const variant = screen.variant;
    if (!status || busy || uncertain || !variant || !sameRevision(seen, status))
      return;
    invalidate();
    const ticket = session.generation;
    state.setState({ busy: "preserve", error: null });
    let timer: ReturnType<typeof watchdog> | undefined;
    try {
      const copy = await live(seen, screen);
      if (ticket !== session.generation) return;
      timer = watchdog(
        "Save unconfirmed. Check the scene library before trying again or replacing the live copy.",
        20000,
      );
      if (!(await timer.wait(save(copy))))
        throw new Error(
          "Could not save the live copy. Try again before replacing it.",
        );
      if (ticket === session.generation)
        state.setState(({ preserved }) => ({
          preserved: [...new Set([...preserved, variant])],
        }));
    } catch (err) {
      if (ticket === session.generation)
        state.setState({ error: errorMessage(err) });
    } finally {
      timer?.stop();
      if (ticket === session.generation) state.setState({ busy: null });
    }
  }

  return { recoverable, live, readPicture, preserve };
}
