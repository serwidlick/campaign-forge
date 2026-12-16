import { samePicture, type Scene } from "@/features/scenes/model";
import { errorMessage } from "@/lib/tauri";
import type { ScreenStatus } from "@/lib/types";
import { createLivePointer } from "./live-pointer";
import { watchdog, type LiveTool, type ScreenSession } from "./screen-session";
import {
  commandStatus,
  hasLiveCopy,
  liveRestriction,
  sameDisplays,
  sameRevision,
  sameTarget,
  screenAudience,
  screenSnapshot,
  type ScreenReceipt,
} from "./screen-status";

export type PrepareLive = () => Promise<
  ((scene: Scene, receipt: ScreenReceipt) => boolean) | undefined
>;

export class LostLiveCopy extends Error {
  constructor() {
    super(
      "The previous live copy is gone. Save your draft before switching screens.",
    );
  }
}

export function createLiveEditing(
  session: ScreenSession,
  invalidate: () => void,
) {
  const { state, send, poll } = session;
  let cancelEntry: (() => void) | undefined;
  let queued: { scene: Scene; moving: boolean } | null = null;

  const pointer = createLivePointer(send);
  state.subscribe(({ liveEdit, status, toolColor }, previous) => {
    if (liveEdit === previous.liveEdit && toolColor === previous.toolColor)
      return;
    if (
      previous.liveEdit?.tool !== liveEdit?.tool ||
      previous.liveEdit?.pointer !== liveEdit?.pointer
    )
      pointer.move(null);
    const addressed = status && commandStatus(status, liveEdit?.destination);
    pointer.bind(
      liveEdit && addressed
        ? {
            epoch: addressed.epoch,
            target: addressed.target,
            revision: addressed.revision,
            proof: liveEdit.proof,
          }
        : null,
      !!(liveEdit?.pointer || liveEdit?.tool),
      toolColor,
    );
  });

  function setToolColor(color: string) {
    if (/^#[0-9a-f]{6}$/i.test(color) && color !== state.getState().toolColor)
      state.setState({ toolColor: color });
  }

  function togglePointer() {
    const { liveEdit } = state.getState();
    if (liveEdit)
      state.setState({
        liveEdit: { ...liveEdit, pointer: !liveEdit.pointer, tool: undefined },
      });
  }

  function setTool(tool?: LiveTool) {
    const { liveEdit, status } = state.getState();
    if (!liveEdit || (tool && !status?.tableMarks)) return;
    state.setState({ liveEdit: { ...liveEdit, tool, pointer: false } });
  }

  // The GM must explicitly enter live editing on a confirmed screen. Merely
  // opening the same scene from the library never grants a live link.
  async function startLive(
    selected: ScreenStatus,
    prepare: PrepareLive,
    protect?: ScreenReceipt,
    scope?: { target: number; signal?: AbortSignal },
  ) {
    const destination = scope?.target;
    const seen = commandStatus(selected, destination);
    if (!seen || scope?.signal?.aborted) return;
    const ticket = session.generation;
    const current = () => {
      const { status, busy, uncertain, liveEdit } = state.getState();
      const now = status && commandStatus(status, destination);
      return (
        ticket === session.generation &&
        !busy &&
        !liveEdit &&
        !uncertain &&
        now?.display === "showing" &&
        sameRevision(seen, now) &&
        sameDisplays(seen, now)
      );
    };
    function checkCopy(status = state.getState().status) {
      if (protect && (!status || !hasLiveCopy(status, protect)))
        throw new LostLiveCopy();
    }
    if (!current() || cancelEntry) return;
    checkCopy();
    const reason = liveRestriction(seen);
    if (reason) throw new Error(reason);
    // Entry isn't a screen command. Keep polling and allow Manage screens
    // to cancel it immediately, even during a save or a slow host read.
    let cancelled = false;
    const interrupted = new Promise<undefined>((resolve) => {
      cancelEntry = () => {
        cancelled = true;
        cancelEntry = undefined;
        resolve(undefined);
      };
    });
    const cancel = () => {
      if (!cancelled) cancelEntry?.();
    };
    scope?.signal?.addEventListener("abort", cancel);
    let timer: ReturnType<typeof watchdog> | undefined;
    try {
      const open = await Promise.race([prepare(), interrupted]);
      if (cancelled || !open) return;
      if (!current())
        throw new Error("The screen changed. Choose Edit live again.");
      checkCopy();
      timer = watchdog();
      const reply = await Promise.race([
        timer.wait(
          send({
            action: "editLive",
            epoch: seen.epoch,
            target: seen.target,
            revision: seen.revision,
          }),
        ),
        interrupted,
      ]);
      if (cancelled || !reply) return;
      checkCopy();
      if (
        !current() ||
        !sameRevision(seen, reply) ||
        reply.display !== "showing" ||
        !sameDisplays(seen, reply) ||
        !reply.live
      )
        throw new Error("The screen changed while loading the live scene.");
      const restricted = liveRestriction(reply);
      if (restricted) throw new Error(restricted);
      if (!reply.liveProof)
        throw new Error("Update the table host to enable live editing.");
      // The other TV can lose the last copy before the next status poll.
      if (protect && !hasLiveCopy(reply, protect)) {
        void poll();
        throw new LostLiveCopy();
      }
      // Adopt the frame and bind its proof together, without another await.
      if (
        !open(reply.live, {
          epoch: reply.epoch,
          targets: screenAudience(reply).targets,
        })
      )
        return;
      invalidate();
      state.setState({
        liveEdit: {
          destination,
          origin: reply.live,
          confirmed: reply.live,
          proof: reply.liveProof,
          pointer: false,
        },
        error: null,
        preview: null,
      });
      return reply.live;
    } finally {
      scope?.signal?.removeEventListener("abort", cancel);
      if (!cancelled) cancelEntry = undefined;
      timer?.stop();
    }
  }

  function stopLive(origin?: Scene) {
    if (!origin) cancelEntry?.();
    const { liveEdit, busy } = state.getState();
    if (!liveEdit || (origin && liveEdit.origin !== origin)) return;
    invalidate();
    if (busy === "updateLive") {
      // The host may already have sent the last frame. Reconcile its revision
      // before another command and retire any render still racing this stop.
      state.setState({ busy: null, uncertain: true });
      void poll();
    }
  }

  // One request in flight, one replaceable draft. Send the first pointer
  // movement immediately and the latest as soon as the TV confirms paint.
  // Never flush/blur the text input or trail a long drag with a frame backlog.
  async function updateLive(origin: Scene, scene: Scene, moving = false) {
    const { liveEdit, status: selected, busy, uncertain } = state.getState();
    const status = selected && commandStatus(selected, liveEdit?.destination);
    if (!liveEdit || liveEdit.origin !== origin || !status || uncertain) return;
    if (scene.id !== origin.id) {
      stopLive(origin);
      return;
    }
    if (
      scene.items.some(
        (item) => !item.hidden && item.kind === "text" && !item.text?.trim(),
      )
    )
      return;
    if (busy === "updateLive") {
      queued = { scene, moving };
      return;
    }
    if (
      busy ||
      (samePicture(scene, liveEdit.confirmed) &&
        (moving || !status.motionFrame))
    )
      return;
    // A scene name is GM-only. An unfinished rename must not interrupt a
    // drag or mark the blank name in the editor as saved on the host.
    const outgoing = scene.name.trim()
      ? scene
      : { ...scene, name: liveEdit.confirmed.name };
    const ticket = session.advance();
    const { epoch, target, revision } = status;
    const timer = watchdog(
      "Live edit unconfirmed. Check the TV before resuming.",
      9000,
    );
    session.trackPending({ epoch, target, revision });
    state.setState({ busy: "updateLive", error: null, preview: null });
    try {
      const { liveProof, ...next } = await timer.wait(
        send({
          action: "updateLive",
          epoch,
          target,
          revision,
          proof: liveEdit.proof,
          scene: outgoing,
          ...(moving && { moving: true }),
        }),
      );
      if (ticket !== session.generation) return;
      if (
        !sameTarget(next, status) ||
        next.revision <= revision ||
        next.display !== "showing" ||
        !sameDisplays(status, next) ||
        !liveProof
      )
        throw new Error("The screen did not confirm this edit. Check the TV.");
      session.confirmed(target);
      const selectedStatus = await session.forSelection(
        next,
        selected.target,
        timer,
      );
      if (ticket !== session.generation) return;
      const latest = queued;
      queued = null;
      const active = state.getState().liveEdit;
      state.setState({
        busy: null,
        ...screenSnapshot(state.getState(), selectedStatus),
        liveEdit: {
          destination: liveEdit.destination,
          origin,
          confirmed: outgoing,
          proof: liveProof,
          pointer: !!active?.pointer,
          tool: next.tableMarks ? active?.tool : undefined,
        },
      });
      if (latest) void updateLive(origin, latest.scene, latest.moving);
    } catch (err) {
      if (ticket !== session.generation) return;
      queued = null;
      state.setState({
        busy: null,
        liveEdit: null,
        uncertain: true,
        error: "Live editing stopped. " + errorMessage(err),
      });
      await poll();
    } finally {
      timer.stop();
    }
  }

  return {
    cancelPendingEntry: () => cancelEntry?.(),
    reset() {
      cancelEntry?.();
      queued = null;
      if (state.getState().liveEdit) state.setState({ liveEdit: null });
    },
    controls: {
      startLive,
      stopLive,
      togglePointer,
      setTool,
      setToolColor,
      point: pointer.move,
      updateLive,
    },
  };
}
