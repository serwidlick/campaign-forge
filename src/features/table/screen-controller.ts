import { createStore } from "zustand/vanilla";

import { samePicture, type Scene } from "@/features/scenes/model";
import { errorMessage } from "@/lib/tauri";
import type {
  ScreenRequest,
  ScreenSource,
  ScreenStatus,
  ScreenSummary,
} from "@/lib/types";

import { createLivePointer } from "./live-pointer";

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
export type PrepareLive = () => Promise<
  ((scene: Scene, receipt: ScreenReceipt) => boolean) | undefined
>;
type Command = Exclude<
  ScreenRequest,
  { action: "status" | "cancelShow" | "pointer" }
>;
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

export type LiveTool =
  { kind: "ink" | "ping" } | { kind: "timer"; until: number };

interface ScreenState {
  status: ScreenStatus | null;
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
  checkPreviousScreen: boolean;
  previousTargets: number[];
  /** Live copies already saved from Scenes or Manage screens. */
  preserved: string[];
  error: string | null;
}

function sameTarget(a: ScreenStatus, b: ScreenStatus) {
  return a.epoch === b.epoch && (a.target ?? 1) === (b.target ?? 1);
}

function sameRevision(a: ScreenStatus, b: ScreenStatus) {
  return sameTarget(a, b) && a.revision === b.revision;
}

/** Target zero includes all connected TVs. Older hosts default to TV one. */
export function screenAudience(status: ScreenStatus | null) {
  const screens = status?.screens?.filter((s) => s.phase === "connected") ?? [];
  const target = status?.target ?? 1;
  const targets =
    target === 0 ? screens : screens.filter((s) => s.target === target);
  return { screens, targets };
}

export function liveRestriction(status: ScreenStatus) {
  const { targets } = screenAudience(status);
  if (targets.some((s) => s.liveEligibility === "wholeBody"))
    return "A handout uses its whole body. Use Preview then Show to review every change.";
  if (!targets.length || targets.some((s) => s.liveEligibility !== "ready"))
    return "Update the table host to check which scenes can be edited live.";
}

// Send a disconnect acknowledgement only for a copy the GM was warned about.
export function lastLiveCopies(status: ScreenStatus) {
  const { screens, targets } = screenAudience(status);
  // A duplicate still painting can't supply a recoverable scene. Prefer a
  // confirmed screen for each layout and skip any with a confirmed spare.
  const lost = new Map<string, ScreenSummary>();
  for (const screen of targets) {
    if (!screen.variant) continue;
    if (lost.get(screen.variant)?.display !== "showing")
      lost.set(screen.variant, screen);
  }
  for (const screen of screens) {
    if (
      screen.variant &&
      screen.display === "showing" &&
      !targets.includes(screen)
    )
      lost.delete(screen.variant);
  }
  return [...lost.values()];
}

export class LostLiveCopy extends Error {
  constructor() {
    super(
      "The previous live copy is gone. Save your draft before switching screens.",
    );
  }
}

export type ScreenReceipt = { epoch: string; targets: ScreenSummary[] };

// The same unsaved layout can survive on a different TV after a group
// presentation. A receipt from another hosting session never matches.
export function hasLiveCopy(status: ScreenStatus, receipt: ScreenReceipt) {
  return (
    status.epoch === receipt.epoch &&
    !!status.screens?.some(
      (s) =>
        s.phase === "connected" &&
        s.display === "showing" &&
        receipt.targets.some(
          (t) =>
            (s.target === t.target &&
              s.pairingRevision === t.pairingRevision &&
              s.revision === t.revision) ||
            (s.target !== t.target && !!s.variant && s.variant === t.variant),
        ),
    )
  );
}

// Dimensions can change without a revision bump, including while the host
// waits for paint. Match by TV so reordering the summaries is harmless.
function sameDisplays(before: ScreenStatus, after: ScreenStatus) {
  if (!before.screens || !after.screens)
    return before.screens === after.screens;
  const previous = screenAudience(before).targets;
  const current = screenAudience(after).targets;
  return (
    previous.length === current.length &&
    previous.every((a) =>
      current.some(
        (b) =>
          a.target === b.target &&
          a.pairingRevision === b.pairingRevision &&
          a.dimensions?.[0] === b.dimensions?.[0] &&
          a.dimensions?.[1] === b.dimensions?.[1],
      ),
    )
  );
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
function watchdog(
  message = "The host was slow to respond. Check the screen before trying again.",
  timeout = 6000,
) {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeout);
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
  let previewing: ScreenSource | undefined;
  let cancelEntry: (() => void) | undefined;
  let queued: { scene: Scene; moving: boolean } | null = null;
  let cancelShow: Extract<ScreenRequest, { action: "cancelShow" }> | null =
    null;

  const pointer = createLivePointer(send);
  state.subscribe(({ liveEdit, status }, previous) => {
    if (liveEdit === previous.liveEdit) return;
    if (
      previous.liveEdit?.tool !== liveEdit?.tool ||
      previous.liveEdit?.pointer !== liveEdit?.pointer
    )
      pointer.move(null);
    pointer.bind(
      liveEdit && status
        ? {
            epoch: status.epoch,
            target: status.target,
            revision: status.revision,
            proof: liveEdit.proof,
          }
        : null,
      !!(liveEdit?.pointer || liveEdit?.tool),
    );
  });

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
      state.setState({
        status,
        busy: null,
        uncertain: false,
        ...previousScreenWarnings(current, status),
        preserved:
          last?.epoch === status.epoch
            ? current.preserved.filter((id) =>
                status.screens?.some((s) => s.variant === id),
              )
            : [],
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
        await run(status, { action: "open" });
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

  // A cached poll can predate a blank on another GM. Read again without
  // taking over the current selection or cancelling an in-flight command.
  async function recoverable(receipt: ScreenReceipt) {
    const ticket = generation;
    function current() {
      const { status, uncertain, busy } = state.getState();
      return (
        ticket === generation &&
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

  async function poll() {
    if (polling || state.getState().busy) return;
    await read();
  }

  // A pairing request may already be waiting on another slot. Resume that
  // handshake instead of issuing another code or replacing a connected TV.
  async function connect() {
    const { status } = state.getState();
    if (!status) return;
    const waiting = status.screens?.find(
      (s) => s.phase === "pairing" || s.phase === "pending",
    );
    if (waiting) {
      if (waiting.target !== status.target)
        await select(status, waiting.target);
    } else if (status.phase === "idle" && status.target !== 0) {
      await run(status, { action: "open" });
    } else {
      await select(status, "add");
    }
  }

  function invalidate() {
    generation++;
    cancelEntry?.();
    polling = false;
    replacing = false;
    previewing = undefined;
    queued = null;
    if (state.getState().liveEdit) state.setState({ liveEdit: null });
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
    cancelEntry?.();
    replacing = false;
    if (
      state.getState().busy === "preview" ||
      state.getState().busy === "select"
    ) {
      invalidate();
      state.setState({ busy: null });
    }
    state.setState({ preview: null });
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
    if (action === "preview") previewing = intent.source;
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
      if (ticket !== generation) return;
      previewing = undefined;
      if (!sameTarget(next, seen) || next.revision < seen.revision) {
        throw new Error("The screen changed. Check its status and try again.");
      }
      cancelShow = null;
      if (
        action === "preview" &&
        (!output || !sameRevision(seen, next) || !sameDisplays(seen, next))
      ) {
        throw new Error("The screen changed. Preview again before showing.");
      }
      state.setState({
        status: next,
        ...previousScreenWarnings(state.getState(), next),
        busy: null,
        uncertain: false,
        preview:
          action === "preview" && output
            ? { ...output, source: intent.source }
            : null,
      });
      return next;
    } catch (err) {
      if (ticket !== generation) return;
      previewing = undefined;
      replacing = false;
      state.setState({ busy: null, error: errorMessage(err), uncertain: true });
      await poll();
    } finally {
      timer.stop();
    }
  }

  async function live(seen: ScreenStatus, screen: ScreenSummary) {
    const timer = watchdog();
    try {
      const reply = await timer.wait(
        send({
          // Old hosts have only a combined read/edit command. Ignore every
          // returned proof on that path and never bind it to the editor.
          action:
            screen.liveEligibility === undefined ? "editLive" : "readLive",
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
            s.target === screen.target &&
            s.revision === screen.revision &&
            s.phase === "connected" &&
            s.pairingRevision === screen.pairingRevision &&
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

  // The GM must explicitly enter live editing on a confirmed screen. Merely
  // opening the same scene from the library never grants a live link.
  async function startLive(
    seen: ScreenStatus,
    prepare: PrepareLive,
    protect?: ScreenReceipt,
  ) {
    const ticket = generation;
    function current() {
      const { status, busy, uncertain, liveEdit } = state.getState();
      return (
        ticket === generation &&
        !busy &&
        !liveEdit &&
        !uncertain &&
        status?.display === "showing" &&
        sameRevision(seen, status) &&
        sameDisplays(seen, status)
      );
    }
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
    const { liveEdit, status, busy, uncertain } = state.getState();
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
    const ticket = ++generation;
    polling = false;
    const { epoch, target, revision } = status;
    const timer = watchdog(
      "Live edit unconfirmed. Check the TV before resuming.",
      9000,
    );
    cancelShow = { action: "cancelShow", epoch, target, revision };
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
      if (ticket !== generation) return;
      if (
        !sameTarget(next, status) ||
        next.revision <= revision ||
        next.display !== "showing" ||
        !sameDisplays(status, next) ||
        !liveProof
      )
        throw new Error("The screen did not confirm this edit. Check the TV.");
      cancelShow = null;
      const latest = queued;
      queued = null;
      state.setState({
        busy: null,
        status: next,
        liveEdit: {
          origin,
          confirmed: outgoing,
          proof: liveProof,
          pointer: !!state.getState().liveEdit?.pointer,
        },
        ...previousScreenWarnings(state.getState(), next),
      });
      if (latest) void updateLive(origin, latest.scene, latest.moving);
    } catch (err) {
      if (ticket !== generation) return;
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
    const ticket = generation;
    state.setState({ busy: "preserve", error: null });
    let timer: ReturnType<typeof watchdog> | undefined;
    try {
      const copy = await live(seen, screen);
      if (ticket !== generation) return;
      timer = watchdog(
        "Save unconfirmed. Check the scene library before trying again or replacing the live copy.",
        20000,
      );
      if (!(await timer.wait(save(copy))))
        throw new Error(
          "Could not save the live copy. Try again before replacing it.",
        );
      if (ticket === generation)
        state.setState(({ preserved }) => ({
          preserved: [...new Set([...preserved, variant])],
        }));
    } catch (err) {
      if (ticket === generation) state.setState({ error: errorMessage(err) });
    } finally {
      timer?.stop();
      if (ticket === generation) state.setState({ busy: null });
    }
  }

  // An emergency Blank must not wait for a target selection, render or save.
  async function blank(seen: ScreenStatus, target: number) {
    if (target === seen.target) return run(seen, { action: "blank" });
    const revision =
      target === 0
        ? seen.groupRevision
        : seen.screens?.find((s) => s.target === target)?.revision;
    if (revision === undefined || state.getState().status?.epoch !== seen.epoch)
      return;
    const timer = watchdog();
    if (!target || seen.target === 0) {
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
    startLive,
    stopLive,
    togglePointer,
    setTool,
    point: pointer.move,
    updateLive,
    preserve,
    blank,
    invalidate,
    dismissPreview,
    disconnected,
    closePanel,
  };
}
