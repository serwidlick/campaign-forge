import { samePicture, type Scene } from "@/features/scenes/model";
import { errorMessage } from "@/lib/tauri";
import type { ScreenStatus } from "@/lib/types";
import { createLiveTools } from "./screen-tools";
import { watchdog, type ScreenSession } from "./screen-session";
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
  let rejectedError: string | undefined;

  const { timerForUpdate, ...tools } = createLiveTools(session);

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
    queued = null;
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
    if (busy) return;
    if (
      samePicture(scene, liveEdit.confirmed) &&
      (moving || !status.motionFrame)
    ) {
      // Discard and Undo can restore the confirmed picture without a send.
      // Keep any newer error that has taken the place of this refusal.
      if (rejectedError && state.getState().error === rejectedError)
        state.setState({ error: null });
      rejectedError = undefined;
      return;
    }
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
    rejectedError = undefined;
    state.setState({ busy: "updateLive", error: null, preview: null });
    const countdown = timerForUpdate(
      liveEdit.confirmed,
      outgoing,
      liveEdit.destination,
    );
    let releaseUnused: (() => void) | undefined;
    try {
      const { liveProof, toolProof, editRejected, ...next } = await timer.wait(
        send({
          action: "updateLive",
          ...(status.sceneChecks && { sceneChecks: true }),
          epoch,
          target,
          revision,
          proof: liveEdit.proof,
          scene: outgoing,
          ...(countdown && { timer: countdown.request }),
          ...(moving && { moving: true }),
        }),
      );
      // A committed pan can return a new timer grant after Stop live.
      // Register it before discarding stale replies so finally can release it.
      if (!editRejected && toolProof)
        releaseUnused = countdown?.receive(next, toolProof);
      if (ticket !== session.generation) return;
      if (editRejected) {
        if (
          !status.sceneChecks ||
          !next.sceneChecks ||
          !sameTarget(next, status) ||
          next.revision !== revision ||
          next.display !== "showing" ||
          liveProof !== liveEdit.proof ||
          !sameDisplays(status, next) ||
          state.getState().liveEdit?.origin !== origin ||
          !outgoing.items.some(
            (i) => i.id === editRejected.itemId && !i.hidden,
          ) ||
          !editRejected.message ||
          !editRejected.code
        )
          throw new Error(
            "Unable to confirm the previous picture. Check the TV.",
          );
        session.confirmed(target);
        const latest = takeQueued();
        rejectedError = "Not sent · " + editRejected.message;
        state.setState({ busy: null, error: rejectedError });
        if (latest && latest.scene !== scene)
          void updateLive(origin, latest.scene, latest.moving);
        return;
      }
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
      const latest = takeQueued();
      state.setState({
        busy: null,
        ...screenSnapshot(state.getState(), selectedStatus),
        liveEdit: {
          destination: liveEdit.destination,
          origin,
          confirmed: outgoing,
          proof: liveProof,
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
      releaseUnused?.();
      timer.stop();
    }
  }

  function takeQueued() {
    const latest = queued;
    queued = null;
    return latest;
  }

  return {
    cancelPendingEntry: () => cancelEntry?.(),
    reset() {
      cancelEntry?.();
      queued = null;
      rejectedError = undefined;
      if (state.getState().liveEdit) state.setState({ liveEdit: null });
    },
    controls: {
      startLive,
      stopLive,
      ...tools,
      cancelQueuedFrame(origin: Scene) {
        if (state.getState().liveEdit?.origin === origin) queued = null;
      },
      updateLive,
    },
  };
}
