import { createStore } from "zustand/vanilla";

import type { Scene } from "@/features/scenes/model";
import type { ScreenRequest, ScreenSource, ScreenStatus } from "@/lib/types";
import { defaultToolColor } from "./live-pointer";
import {
  commandStatus,
  committedMediaTargets,
  nextScreen,
  pairingScreen,
  sameDisplays,
  sameRevision,
  sameSnapshot,
  sameTarget,
  screenAudience,
  screenSnapshot,
  type ScreenSnapshot,
} from "./screen-status";

export type ShowScope = {
  target: number;
  valid: () => boolean;
  /** Approval privately inspected in Now playing, independent of Scenes. */
  approval?: { source: ScreenSource; proof: string };
};
type Preview = NonNullable<ScreenStatus["preview"]> & {
  source: ScreenSource;
  scope?: ShowScope;
};
export type Command = Exclude<
  ScreenRequest,
  {
    action:
      | "status"
      | "cancelShow"
      | "retryPaint"
      | "pointer"
      | "beginTool"
      | "countdown"
      | "playback"
      | "stopAudio"
      | "triggerVisual"
      | "clearVisual";
  }
>;

export type LiveTool =
  { kind: "pointer" | "ink" | "ping" } | { kind: "timer"; until: number };

export type ToolSource = "edit" | "monitor";

interface ScreenState extends ScreenSnapshot {
  toolColor: string;
  activeTool?: {
    source: ToolSource;
    tool: LiveTool;
    ready: boolean;
    seconds?: number;
  };
  toolError?: { source: ToolSource; message: string };
  liveEdit: {
    /** A map in Now playing owns its destination independently of Scenes. */
    destination?: number;
    /** Only the receipt that split this TV from its previous Show. */
    splitFrom?: string;
    origin: Scene;
    confirmed: Scene;
    proof: string;
  } | null;
  preview: Preview | null;
  busy: Command["action"] | "select" | null;
  uncertain: boolean;
  error: string | null;
}

export class CommandTimeout extends Error {}

// Release the polling and command guards even when the browser never gets a
// response. A late result cannot win the race or start a deferred Show.
export function watchdog(
  message = "The host was slow to respond. Check the screen before trying again.",
  timeout = 6000,
) {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CommandTimeout(message)), timeout);
  });
  return {
    wait: <T>(work: Promise<T>) => Promise.race([work, deadline]),
    stop: () => clearTimeout(timer),
  };
}

type Cancellation = Extract<ScreenRequest, { action: "cancelShow" }>;
export type ScreenSession = ReturnType<typeof createScreenSession>;

// A pending Show can commit during the status read for the editor's
// selection. The group revision counts the advances of every member.
function showCommitted(reply: ScreenStatus, current: ScreenStatus) {
  const { targets } = screenAudience(reply);
  return (
    targets.length > 0 &&
    current.revision === reply.revision + targets.length &&
    committedMediaTargets(targets, screenAudience(current).targets).length ===
      targets.length
  );
}

// All commands share one generation, even across destinations. A live frame
// supersedes a poll without tearing down its own live link. A new selection
// invalidates the entire previous interaction before it requests a pairing.
export function createScreenSession(
  send: (input: ScreenRequest) => Promise<ScreenStatus>,
  invalidate: () => void,
  open: (status: ScreenStatus) => Promise<ScreenStatus | undefined>,
) {
  const state = createStore<ScreenState>(() => ({
    status: null,
    toolColor: defaultToolColor,
    liveEdit: null,
    preview: null,
    busy: null,
    uncertain: false,
    checkPreviousScreen: false,
    previousTargets: [],
    error: null,
  }));
  let generation = 0;
  let polling = false;
  let replacing = false;
  let cancelShow: Cancellation | null = null;

  // An addressed reply carries fresh summaries for all connected screens.
  // Keep the editor pointed at its own screen. If it needs a pairing phrase
  // or the aggregate for All screens, only the host can supply those.
  async function forSelection(
    reply: ScreenStatus,
    target: number,
    timer: ReturnType<typeof watchdog>,
    action?: Command["action"],
  ) {
    if (reply.target === target) return reply;
    const selected = target !== 0 && commandStatus(reply, target);
    if (selected) return selected;
    const status = await timer.wait(send({ action: "status", target }));
    if (status.target !== target || status.epoch !== reply.epoch)
      throw new Error("Screen selection changed.");
    const addressed = commandStatus(status, reply.target);
    if (
      !addressed ||
      !sameDisplays(addressed, reply) ||
      (!sameRevision(addressed, reply) &&
        !(action === "show" && showCommitted(reply, addressed)))
    )
      throw new Error("The screen changed. Check its status and try again.");
    return status;
  }

  async function select(seen: ScreenStatus, choice: number | "add") {
    const { status, busy, uncertain } = state.getState();
    if (
      !status?.screens ||
      !sameRevision(seen, status) ||
      uncertain ||
      cancelShow ||
      (busy && busy !== "preview" && busy !== "select")
    )
      return;
    const target = choice === "add" ? nextScreen(status) : choice;
    if (target === null) return;
    if (
      choice !== "add" &&
      (target === 0
        ? !status.screens.some((s) => s.phase === "connected")
        : !status.screens.some((s) => s.target === target))
    )
      return;
    invalidate();
    state.setState({ busy: "select", preview: null, error: null });
    await read({ target, add: choice === "add" });
  }

  async function read(selection?: { target: number; add: boolean }) {
    const previous = state.getState().status;
    const target = selection?.target ?? previous?.target ?? 1;
    polling = true;
    const ticket = generation;
    const timer = watchdog();
    try {
      // A status read can overtake a delayed Show or sound test. Retry
      // cancellation until the host has retired the exact request.
      const recovering = cancelShow;
      const reply = await timer.wait(
        send(
          recovering ?? {
            action: "status",
            target,
          },
        ),
      );
      if (ticket !== generation) return;
      if (
        reply.target !== (recovering?.target ?? target) ||
        (selection && reply.epoch !== previous?.epoch)
      )
        throw new Error("Screen selection changed.");
      if (
        recovering &&
        reply.epoch === recovering.epoch &&
        (reply.revision < recovering.revision ||
          // Keeping a different pending Show intact can retire the proof
          // without advancing the picture. Require an explicit receipt.
          (reply.revision === recovering.revision &&
            (!reply.supersedePlayback ||
              reply.cancelledRevision !== recovering.revision)))
      )
        throw new Error("The pending presentation has not been cancelled.");
      cancelShow = null;
      const status = recovering
        ? await forSelection(reply, target, timer)
        : reply;
      if (ticket !== generation) return;
      const current = state.getState();
      const last = current.status;
      if (last && sameTarget(last, status) && last.revision > status.revision)
        throw new Error("Screen status is out of date.");
      const destination =
        current.liveEdit?.destination ?? current.preview?.scope?.target;
      const before = last && commandStatus(last, destination);
      const now = commandStatus(status, destination);
      const changed =
        !before ||
        !now ||
        !sameRevision(before, now) ||
        ((!!current.preview || !!current.liveEdit) &&
          !sameDisplays(before, now));
      const lostLink =
        current.liveEdit &&
        (changed ||
          now?.display !== "showing" ||
          (before?.sceneControls && !now.sceneControls));
      // Only reopen for the immediately following clear or expiry. A new
      // session, another GM's action or a failed poll cancels replacement.
      const reopen =
        replacing &&
        last &&
        sameTarget(last, status) &&
        status.phase === "idle" &&
        status.revision === last.revision + 1;
      if (changed) replacing = false;
      const snapshot = screenSnapshot(current, status);
      if (
        !changed &&
        !lostLink &&
        !current.busy &&
        !current.uncertain &&
        sameSnapshot(current, snapshot)
      )
        return;
      state.setState({
        ...snapshot,
        busy: null,
        uncertain: false,
        ...(changed && {
          preview: null,
          error: recovering ? current.error : null,
        }),
        ...(lostLink && {
          liveEdit: null,
          error:
            "The screen changed. Check its current picture before continuing.",
        }),
      });
      if (
        reopen ||
        (selection?.add &&
          status.phase === "idle" &&
          nextScreen(status) === target)
      )
        await open(status);
    } catch {
      if (ticket === generation) {
        replacing = false;
        state.setState({
          busy: null,
          uncertain: true,
          preview: null,
          liveEdit: null,
          ...(state.getState().liveEdit && {
            error:
              "The connection was interrupted. Check the screens before continuing.",
          }),
        });
      }
    } finally {
      timer.stop();
      if (ticket === generation) polling = false;
    }
  }

  async function poll() {
    if (polling || state.getState().busy) return;
    await read();
  }

  // A pairing request may already be waiting on another slot. Resume that
  // handshake instead of issuing another code or replacing a connected TV.
  async function connect() {
    const { status } = state.getState();
    if (!status) return;
    const waiting = pairingScreen(status);
    if (waiting) {
      if (waiting.target !== status.target)
        await select(status, waiting.target);
    } else if (status.phase === "idle" && status.target !== 0) {
      await open(status);
    } else {
      await select(status, "add");
    }
  }

  return {
    state,
    send,
    poll,
    forSelection,
    select,
    connect,
    get generation() {
      return generation;
    },
    advance() {
      polling = false;
      return ++generation;
    },
    replaceOnClear(replace: boolean) {
      replacing = replace;
    },
    // Hold the original revision until the host confirms delivery or a
    // recovery poll has retired the request. Invalidation alone is not proof.
    trackPending(version: Omit<Cancellation, "action">) {
      cancelShow = { action: "cancelShow", ...version };
    },
    get pending() {
      return !!cancelShow;
    },
    confirmed(target: number) {
      if (cancelShow?.target === target) cancelShow = null;
    },
  };
}
