import { errorMessage } from "@/lib/tauri";
import type {
  CountdownAction,
  ScreenRequest,
  ScreenSource,
  ScreenStatus,
  ScreenSummary,
} from "@/lib/types";
import { createLiveCopies } from "./screen-copies";
import { createLiveEditing } from "./screen-live";
import { createPlaybackControls } from "./screen-playback";
import { createVisualControls, sampleHostClock } from "./screen-visuals";
import {
  CommandTimeout,
  createScreenSession,
  watchdog,
  type Command,
  type ShowScope,
} from "./screen-session";
import {
  commandStatus,
  lastLiveCopies,
  sameDisplays,
  sameRevision,
  sameTarget,
  screenSnapshot,
  soundTestSelection,
} from "./screen-status";

export { LostLiveCopy, type PrepareLive } from "./screen-live";
export type { LiveTool } from "./screen-session";
export {
  displayLabel,
  hasLiveCopy,
  lastLiveCopies,
  liveRestriction,
  maxScreens,
  nextScreen,
  screenAudience,
  type ScreenReceipt,
} from "./screen-status";

type Intent =
  | {
      action: Exclude<
        Command["action"],
        | "preview"
        | "show"
        | "page"
        | "disconnect"
        | "readLive"
        | "editLive"
        | "updateLive"
      >;
    }
  | { action: "show"; fade?: boolean }
  | { action: "disconnect"; replace?: boolean }
  | { action: "preview"; source: ScreenSource }
  | { action: "page"; page: number };

/** One controller per GM workspace. A user action supersedes older reads.
 * Blank can also interrupt a save, preview or presentation already in flight. */
export function createScreenController(
  request: (input: ScreenRequest) => Promise<ScreenStatus>,
  flush: () => Promise<boolean>,
) {
  const { send, deadline, hostNow } = sampleHostClock(request);
  const session = createScreenSession(send, invalidate, (status) =>
    run(status, { action: "open" }),
  );
  const { state, poll, select, connect } = session;
  const { recoverable, live, preserve } = createLiveCopies(session, invalidate);
  const editing = createLiveEditing(session, invalidate);
  let previewing: ScreenSource | undefined;
  let presentingTo: number | undefined;

  function invalidate() {
    session.advance();
    session.replaceOnClear(false);
    previewing = undefined;
    presentingTo = undefined;
    editing.reset();
  }

  // A draft can disappear during a render. Retire only its own request,
  // never a newer preview, target selection or presentation.
  function dismissPreview(source: ScreenSource) {
    if (previewing === source) {
      invalidate();
      state.setState({ busy: null });
    }
    if (state.getState().preview?.source === source)
      state.setState({ preview: null });
  }

  function disconnected() {
    invalidate();
    state.setState({
      busy: null,
      uncertain: true,
      preview: null,
      error:
        "The table host is unavailable. Changes remain private until you reconnect and review them.",
    });
  }

  function closePanel() {
    editing.cancelPendingEntry();
    session.replaceOnClear(false);
    if (
      state.getState().busy === "preview" ||
      state.getState().busy === "select"
    ) {
      invalidate();
      state.setState({ busy: null });
    }
    state.setState({ preview: null });
  }

  async function run(seen: ScreenStatus, intent: Intent, scope?: ShowScope) {
    const { status, preview, busy, uncertain } = state.getState();
    if (!status || !sameRevision(seen, status)) return;
    const { action } = intent;
    if (scope && action !== "preview" && action !== "show") return;
    const addressed = commandStatus(seen, scope?.target);
    const current = commandStatus(status, scope?.target);
    if (!addressed || !current || !sameRevision(addressed, current)) return;
    if (
      seen.target === 0 &&
      !["preview", "show", "blank", "testSound"].includes(action)
    )
      return;
    if (action !== "blank" && (busy || uncertain)) return;
    if (action === "testSound" && !soundTestSelection(status)?.canStart) return;
    if (action === "show" && (!preview || preview.scope !== scope)) return;
    invalidate();
    const ticket = session.generation;
    let timer = watchdog();
    const version = {
      epoch: addressed.epoch,
      revision: addressed.revision,
      target: addressed.target,
    };
    if (action === "preview") previewing = intent.source;
    presentingTo = scope?.target;
    session.replaceOnClear(action === "disconnect" && !!intent.replace);
    state.setState({ busy: action, error: null, preview: null });
    try {
      let command: Command;
      if (action === "preview" || action === "show") {
        if (!(await timer.wait(flush()))) {
          throw new Error("Save your edits or resolve any conflicts first.");
        }
        if (ticket !== session.generation) return;
        if (scope && !scope.valid())
          throw new Error(
            "The scene or its screens changed. Choose Show again.",
          );
        // A slow save must not consume the time allowed for the host command.
        timer.stop();
        timer = watchdog();
      }
      if (action === "preview") {
        command = { ...version, action, ...intent.source };
      } else if (action === "show") {
        if (!preview) return;
        session.trackPending(version);
        command = {
          ...version,
          action,
          ...preview.source,
          proof: preview.proof,
          ...(intent.fade && preview.source.scene && { fade: true }),
        };
      } else if (action === "page") {
        command = { ...version, action, page: intent.page };
      } else if (action === "disconnect") {
        const copy = lastLiveCopies(seen)[0]?.variant;
        command = { ...version, action, ...(copy && { proof: copy }) };
      } else {
        command = { ...version, action };
      }
      const { preview: output, ...next } = await timer.wait(send(command));
      if (ticket !== session.generation) return;
      if (!sameTarget(next, addressed) || next.revision < addressed.revision) {
        throw new Error("The screen changed. Check its status and try again.");
      }
      session.confirmed(addressed.target);
      if (
        action === "preview" &&
        (!output ||
          !sameRevision(addressed, next) ||
          !sameDisplays(addressed, next))
      ) {
        throw new Error("The screen changed. Preview again before showing.");
      }
      const selected = await session.forSelection(
        next,
        seen.target,
        timer,
        action,
      );
      if (ticket !== session.generation) return;
      previewing = undefined;
      state.setState({
        ...screenSnapshot(state.getState(), selected),
        busy: null,
        uncertain: session.pending,
        preview:
          action === "preview" && output
            ? { ...output, source: intent.source, ...(scope && { scope }) }
            : null,
      });
      if (session.pending) await poll();
      return next;
    } catch (err) {
      if (ticket !== session.generation) return;
      // A timed-out request can still reach the host. Retire only its
      // original revision, and leave explicitly rejected tests alone.
      if (action === "testSound" && err instanceof CommandTimeout)
        session.trackPending(version);
      previewing = undefined;
      session.replaceOnClear(false);
      state.setState({ busy: null, error: errorMessage(err), uncertain: true });
      await poll();
    } finally {
      if (ticket === session.generation) presentingTo = undefined;
      timer.stop();
    }
  }

  // An emergency Blank must not wait for a target selection, render or save.
  async function blank(seen: ScreenStatus, target: number) {
    if (target === seen.target) return run(seen, { action: "blank" });
    const revision = commandStatus(seen, target)?.revision;
    if (revision === undefined || state.getState().status?.epoch !== seen.epoch)
      return;
    const timer = watchdog();
    const { liveEdit, preview } = state.getState();
    const addressed =
      presentingTo ?? liveEdit?.destination ?? preview?.scope?.target;
    if (
      !target ||
      seen.target === 0 ||
      addressed === 0 ||
      addressed === target
    ) {
      invalidate();
      state.setState({ busy: null, preview: null, uncertain: true });
    }
    try {
      await timer.wait(
        send({ action: "blank", epoch: seen.epoch, revision, target }),
      );
    } catch (err) {
      state.setState({
        error: errorMessage(err),
        uncertain: true,
        preview: null,
      });
    } finally {
      timer.stop();
      await poll();
    }
  }

  return {
    state,
    poll,
    recoverable,
    select,
    connect,
    run,
    live,
    hostNow,
    ...editing.controls,
    preserve,
    blank,
    ...createPlaybackControls(session),
    visual: createVisualControls(session, deadline),
    async countdown(
      epoch: string,
      screens: ScreenSummary[],
      id: string,
      op: CountdownAction,
    ) {
      const { status, uncertain } = state.getState();
      const presentationId = screens[0]?.presentationId;
      if (uncertain || status?.epoch !== epoch || !presentationId)
        throw new Error(
          "Check the playing scene before controlling a countdown.",
        );
      const targets = screens.map(({ target, revision, countdownSeq: seq }) => {
        const current = status.screens.find((s) => s.target === target);
        if (
          seq == null ||
          !current ||
          current.presentationId !== presentationId ||
          current.revision !== revision ||
          current.countdownSeq !== seq
        )
          throw new Error(
            "The countdown changed. Check the screens and try again.",
          );
        return { target, revision, seq };
      });
      const timer = watchdog(
        "Countdown unconfirmed. Check the screens before trying again.",
        4500,
      );
      try {
        await timer.wait(
          send({
            action: "countdown",
            target: status.target,
            epoch,
            presentationId,
            countdown: { id, op, targets, acceptByMs: deadline(epoch) },
          }),
        );
      } finally {
        timer.stop();
        await poll();
      }
    },
    invalidate,
    dismissPreview,
    disconnected,
    closePanel,
  };
}
