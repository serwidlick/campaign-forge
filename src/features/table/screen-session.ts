import { createStore } from "zustand/vanilla";

import type { Scene } from "@/features/scenes/model";
import type { ScreenRequest, ScreenSource, ScreenStatus } from "@/lib/types";
import { defaultToolColor } from "./live-pointer";
import {
  nextScreen,
  pairingScreen,
  sameDisplays,
  sameRevision,
  sameSnapshot,
  sameTarget,
  screenSnapshot,
  type ScreenSnapshot,
} from "./screen-status";

type Preview = NonNullable<ScreenStatus["preview"]> & { source: ScreenSource };
export type Command = Exclude<
  ScreenRequest,
  { action: "status" | "cancelShow" | "pointer" | "playback" | "stopAudio" }
>;

export type LiveTool =
  { kind: "ink" | "ping" } | { kind: "timer"; until: number };

interface ScreenState extends ScreenSnapshot {
  toolColor: string;
  liveEdit: {
    origin: Scene;
    confirmed: Scene;
    proof: string;
    pointer: boolean;
    tool?: LiveTool;
  } | null;
  preview: Preview | null;
  busy: Command["action"] | "select" | "preserve" | null;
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

// All commands use the same selected audience and generation. A live frame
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
    preserved: [],
    error: null,
  }));
  let generation = 0;
  let polling = false;
  let replacing = false;
  let cancelShow: Cancellation | null = null;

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
    const target = selection?.target ?? previous?.target;
    polling = true;
    const ticket = generation;
    const timer = watchdog();
    try {
      // A status read can overtake a delayed Show or sound test. Retry
      // cancellation until the host has retired that revision.
      const recovering = cancelShow;
      const status = await timer.wait(
        send(
          recovering ?? {
            action: "status",
            ...(target !== undefined && { target }),
          },
        ),
      );
      if (ticket !== generation) return;
      if (
        (status.target ?? 1) !== (target ?? 1) ||
        (selection && status.epoch !== previous?.epoch)
      )
        throw new Error("Screen selection changed.");
      if (
        recovering &&
        status.epoch === recovering.epoch &&
        status.revision <= recovering.revision
      )
        throw new Error("The pending presentation has not been cancelled.");
      cancelShow = null;
      const current = state.getState();
      const last = current.status;
      if (last && sameTarget(last, status) && last.revision > status.revision)
        throw new Error("Screen status is out of date.");
      const changed =
        !last ||
        !sameRevision(last, status) ||
        ((!!current.preview || !!current.liveEdit) &&
          !sameDisplays(last, status));
      const lostLink =
        current.liveEdit && (changed || status.display !== "showing");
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
            "Live editing stopped because the screen changed. Your draft is private.",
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
              "Live editing stopped because the connection was interrupted. Check the screen before editing live again.",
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
    confirmed() {
      cancelShow = null;
    },
  };
}
