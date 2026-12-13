import { createStore } from "zustand/vanilla";

import { errorMessage } from "@/lib/tauri";
import type {
  ScreenRequest,
  ScreenSource,
  ScreenStatus,
  ScreenSummary,
} from "@/lib/types";

import { audienceOf } from "./players-model";

export function publicHandout(element: Record<string, unknown>): boolean {
  return element.shared === true && audienceOf(element)?.length === 0;
}

export function displayLabel(
  status: Pick<ScreenSummary, "phase" | "display">,
): string {
  if (status.display === "clearing") return "Clear unconfirmed";
  if (status.display === "expired") return "Expired";
  switch (status.phase) {
    case "idle":
      return "Disconnected";
    case "pairing":
      return "Waiting for a screen";
    case "pending":
      return "Check pairing phrase";
    case "closing":
      return "Disconnecting";
    case "connected":
      switch (status.display) {
        case "sending":
          return "Sending…";
        case "showing":
          return "On screen";
        case "blank":
          return "Blank";
        case "mixed":
          return "Different items";
        default:
          return "Screen offline";
      }
  }
}

export const maxScreens = 8;

export function nextScreen(status: ScreenStatus) {
  const screens = status.screens;
  if (
    !screens ||
    screens.some((s) => s.phase === "pairing" || s.phase === "pending")
  )
    return null;
  for (let target = 1; target <= maxScreens; target++) {
    if (!screens.some((s) => s.target === target)) return target;
  }
  return null;
}

type Preview = NonNullable<ScreenStatus["preview"]> & { source: ScreenSource };
type Command = Exclude<ScreenRequest, { action: "status" | "cancelShow" }>;
type Intent =
  | { action: Exclude<Command["action"], "preview" | "page" | "disconnect"> }
  | { action: "disconnect"; replace?: boolean }
  | { action: "preview"; source: ScreenSource }
  | { action: "page"; page: number };

interface ScreenState {
  status: ScreenStatus | null;
  draft: ScreenSource | null;
  preview: Preview | null;
  busy: Command["action"] | "select" | null;
  uncertain: boolean;
  checkPreviousScreen: boolean;
  previousTargets: number[];
  error: string | null;
}

function sameTarget(a: ScreenStatus, b: ScreenStatus) {
  return a.epoch === b.epoch && (a.target ?? 1) === (b.target ?? 1);
}

function sameRevision(a: ScreenStatus, b: ScreenStatus) {
  return sameTarget(a, b) && a.revision === b.revision;
}

function previousScreenWarnings(current: ScreenState, status: ScreenStatus) {
  const last = current.status;
  const sameHost = last?.epoch === status.epoch;
  const targets = new Set(
    sameHost && current.checkPreviousScreen ? current.previousTargets : [],
  );
  // Acknowledge a missed clear once, even while controlling another TV.
  // Keep it visible through pairing the next TV until the GM dismisses it.
  for (const target of status.expiredTargets ?? []) {
    if (!sameHost || !last.expiredTargets?.includes(target))
      targets.add(target);
  }
  if (
    !status.expiredTargets &&
    status.phase === "idle" &&
    status.display === "expired" &&
    (!last || !sameRevision(last, status))
  )
    targets.add(status.target ?? 1);
  return {
    previousTargets: [...targets],
    checkPreviousScreen: targets.size > 0,
  };
}

// Release the polling and command guards even when the browser never gets a
// response. A late result cannot win the race or start a deferred Show.
function watchdog() {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            "The host was slow to respond. Check the screen before trying again.",
          ),
        ),
      6000,
    );
  });
  return {
    wait: <T>(work: Promise<T>) => Promise.race([work, deadline]),
    stop: () => clearTimeout(timer),
  };
}

/** One controller per GM workspace. A user action supersedes older reads.
 * Blank can also interrupt a save, preview or presentation already in flight. */
export function createScreenController(
  send: (input: ScreenRequest) => Promise<ScreenStatus>,
  flush: () => Promise<boolean>,
) {
  const state = createStore<ScreenState>(() => ({
    status: null,
    draft: null,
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
  let cancelShow: Extract<ScreenRequest, { action: "cancelShow" }> | null =
    null;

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
    state.setState({ busy: "select", preview: null, draft: null, error: null });
    await read({ target, add: choice === "add" });
  }

  async function read(selection?: { target: number; add: boolean }) {
    const previous = state.getState().status;
    const target = selection?.target ?? previous?.target;
    polling = true;
    const ticket = generation;
    const timer = watchdog();
    try {
      // A status read can overtake a Show that is still scanning the folder.
      // Retry cancellation until the host has retired that revision.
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
      const changed = !last || !sameRevision(last, status);
      // Only reopen for the immediately following clear or expiry. A new
      // session, another GM's action or a failed poll cancels replacement.
      const reopen =
        replacing &&
        last &&
        sameTarget(last, status) &&
        status.phase === "idle" &&
        status.revision === last.revision + 1;
      if (changed) replacing = false;
      state.setState({
        status,
        busy: null,
        uncertain: false,
        ...previousScreenWarnings(current, status),
        ...(changed && {
          preview: null,
          error: recovering ? current.error : null,
        }),
        // A changed roster or another GM's action invalidates approval,
        // but it must not discard the message still being composed here.
        ...((status.phase !== "connected" || status.epoch !== last?.epoch) && {
          draft: null,
        }),
      });
      if (
        reopen ||
        (selection?.add &&
          status.phase === "idle" &&
          nextScreen(status) === target)
      )
        await run(status, { action: "open" });
    } catch {
      if (ticket === generation) {
        replacing = false;
        state.setState({ busy: null, uncertain: true, preview: null });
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

  function invalidate() {
    generation++;
    polling = false;
    replacing = false;
  }

  function closePanel() {
    replacing = false;
    if (
      state.getState().busy === "preview" ||
      state.getState().busy === "select"
    ) {
      invalidate();
      state.setState({ busy: null });
    }
    state.setState({ preview: null, draft: null });
  }

  async function run(seen: ScreenStatus, intent: Intent) {
    const { status, preview, busy, uncertain } = state.getState();
    if (!status || !sameRevision(seen, status)) return;
    const { action } = intent;
    if (seen.target === 0 && !["preview", "show", "blank"].includes(action))
      return;
    if (action !== "blank" && (busy || uncertain)) return;
    if (action === "show" && !preview) return;
    invalidate();
    const ticket = generation;
    let timer = watchdog();
    replacing = action === "disconnect" && !!intent.replace;
    state.setState({ busy: action, error: null, preview: null });
    try {
      const version = {
        epoch: seen.epoch,
        revision: seen.revision,
        ...(seen.target !== undefined && { target: seen.target }),
      };
      let command: Command;
      if (action === "preview" || action === "show") {
        if (!(await timer.wait(flush()))) {
          throw new Error("Save your edits or resolve any conflicts first.");
        }
        if (ticket !== generation) return;
        // A slow save must not consume the time allowed for the host command.
        timer.stop();
        timer = watchdog();
      }
      if (action === "preview") {
        command = { ...version, action, ...intent.source };
      } else if (action === "show") {
        if (!preview) return;
        cancelShow = { action: "cancelShow", ...version };
        command = {
          ...version,
          action,
          ...preview.source,
          proof: preview.proof,
        };
      } else if (action === "page") {
        command = { ...version, action, page: intent.page };
      } else {
        command = { ...version, action };
      }
      const { preview: output, ...next } = await timer.wait(send(command));
      if (ticket !== generation) return;
      if (!sameTarget(next, seen) || next.revision < seen.revision) {
        throw new Error("The screen changed. Check its status and try again.");
      }
      cancelShow = null;
      if (action === "preview" && (!output || !sameRevision(seen, next))) {
        throw new Error("The screen changed. Preview again before showing.");
      }
      state.setState({
        status: next,
        ...previousScreenWarnings(state.getState(), next),
        busy: null,
        uncertain: false,
        ...((action === "show" ||
          action === "blank" ||
          action === "disconnect") && { draft: null }),
        preview:
          action === "preview" && output
            ? { ...output, source: intent.source }
            : null,
      });
    } catch (err) {
      if (ticket !== generation) return;
      replacing = false;
      state.setState({ busy: null, error: errorMessage(err), uncertain: true });
      await poll();
    } finally {
      timer.stop();
    }
  }

  return { state, poll, select, run, invalidate, closePanel };
}
