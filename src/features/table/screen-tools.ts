import { createStore } from "zustand/vanilla";
import { cameraOnly, samePicture, type Scene } from "@/features/scenes/model";
import { errorMessage } from "@/lib/tauri";
import type { SceneStep, ScreenStatus, ScreenSummary } from "@/lib/types";
import {
  createLivePointer,
  markLifetime,
  type ToolFeedback,
  type ToolLink,
} from "./live-pointer";
import {
  commandStatus,
  liveRestriction,
  sameDisplays,
  sameRevision,
  screenAudience,
} from "./screen-status";
import type { LiveTool, ScreenSession, ToolSource } from "./screen-session";

type Activation = {
  tool: LiveTool;
  source: ToolSource;
  seen: ScreenStatus;
  origin?: Scene;
  link?: ToolLink;
  rotated?: ToolLink;
  redraw?: Scene;
  resume?: { point?: [number, number] | null };
  expires: number;
  renewing?: boolean;
};

// Now playing can redraw all screens while its tool addresses just one.
// Only a redraw that covers the entire original tool audience can renew it.
function followsRedraw(entry: Activation, destination?: number) {
  if (entry.source === "edit") return destination === undefined;
  return (
    (entry.tool.kind === "timer" || entry.tool.kind === "pointer") &&
    destination !== undefined &&
    (destination === 0 || destination === entry.seen.target)
  );
}

function sameShow(a: ScreenStatus, b: ScreenStatus) {
  return (
    a.epoch === b.epoch &&
    sameDisplays(a, b) &&
    screenAudience(a).targets.every((s) =>
      screenAudience(b).targets.some(
        (t) =>
          !!s.presentationId &&
          s.target === t.target &&
          s.sceneId === t.sceneId &&
          s.presentationId === t.presentationId,
      ),
    )
  );
}

// The host omits liveEligibility until a TV acknowledges its paint. This
// transient summary may keep a selection, but can never authorize input.
export function canAwaitScenePaint(screen: ScreenSummary) {
  return (
    screen.phase === "connected" &&
    ((screen.display === "sending" && !screen.liveEligibility) ||
      (screen.display === "showing" && screen.liveEligibility === "ready")) &&
    screen.sceneId != null &&
    !screen.failed &&
    !screen.background &&
    !screen.pendingPlayback &&
    !screen.playback?.interrupted
  );
}

/** Live input belongs to the workspace. Mounting a second toolbar or
 * expanding the monitor must never start a second heartbeat or send. */
export function createLiveTools({ state, send }: ScreenSession) {
  // Only the surface that owns input subscribes to high-frequency movement.
  // Updating the screen session here would repaint the whole editor dock.
  const toolFeedback = createStore<ToolFeedback | undefined>(() => undefined);
  let current: Activation | undefined;
  let interval: ReturnType<typeof setInterval> | undefined;
  let releasing: Promise<void> | undefined;
  let acquiring: Promise<void> | undefined;
  const pointer = createLivePointer(
    async (sample) => {
      const entry = current;
      try {
        const reply = await send(sample);
        if (entry && entry.link?.proof === sample.proof)
          entry.expires = performance.now() + markLifetime;
        return reply;
      } catch (err) {
        if (entry?.link?.proof === sample.proof) fail(entry, err);
        throw err;
      }
    },
    (feedback) => {
      if (current) toolFeedback.setState(feedback, true);
    },
  );

  function release(link: ToolLink) {
    // The short host lease also covers disconnect.
    const done = send({
      ...link,
      action: "pointer",
      point: null,
      sample: { op: "release" },
    })
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (releasing === done) releasing = undefined;
      });
    releasing = done;
  }

  function stopTool(source?: ToolSource) {
    const entry = current;
    if (!entry || (source && source !== entry.source)) return;
    current = undefined;
    clearInterval(interval);
    pointer.cancel();
    if (entry.link) release(entry.link);
    toolFeedback.setState(undefined, true);
    state.setState({ activeTool: undefined });
  }

  // Never carry a tool grant across a reveal, a changed source or a
  // different layout. Counter commands only replace one foreground item.
  function valueChange(before: Scene, after: Scene) {
    if (
      !state.getState().status?.sceneControls ||
      before.items.length !== after.items.length
    )
      return false;
    const changed = before.items.filter((item, i) => item !== after.items[i]);
    const current = changed[0];
    if (changed.length !== 1 || !current || current.hidden || current.locked)
      return false;
    const next = after.items[before.items.indexOf(current)]!;
    if (
      current.kind === "progress" &&
      next.progress?.total === (current.progress?.total ?? 6)
    )
      return (
        JSON.stringify({ ...current, progress: next.progress }) ===
        JSON.stringify(next)
      );
    if (current.kind === "dice")
      return (
        JSON.stringify({ ...current, dice: next.dice }) === JSON.stringify(next)
      );
    return false;
  }

  // Classify the actual command once. A step changes runtime state outside
  // the layout. A reviewed reveal, caption or source swap must never carry
  // monitor input onto the new picture, even if the same map is still there.
  function prepareToolUpdate(
    before: Scene,
    after: Scene,
    destination?: number,
    step?: SceneStep,
    reviewProof?: string,
  ) {
    const entry = current;
    if (!entry) return;
    const sameLayout = step
      ? samePicture(before, after)
      : cameraOnly(before, after) || valueChange(before, after);
    entry.redraw =
      followsRedraw(entry, destination) && !reviewProof && sameLayout
        ? after
        : undefined;
    // Only a countdown can rotate its grant in the paint transaction.
    // A pointer must obtain new permission on the confirmed revision.
    if (
      !entry.redraw ||
      entry.tool.kind !== "timer" ||
      !entry.link ||
      Math.min(entry.tool.until, entry.expires) <= performance.now()
    )
      return;
    const { target, proof } = entry.link;
    return {
      request: { target, proof },
      receive(reply: ScreenStatus, proof: string) {
        const seen = commandStatus(reply, target);
        if (!seen) return;
        const link = {
          epoch: seen.epoch,
          target,
          revision: seen.revision,
          proof,
        };
        entry.rotated = link;
        return () => {
          if (entry.rotated === link) {
            entry.rotated = undefined;
            release(link);
          }
        };
      },
    };
  }

  function fail(entry: Activation, err: unknown) {
    if (entry !== current) return;
    // A sample can cross our own redraw on its way to the TV. Wait for
    // the update reply to rebind the tool or stop the edit.
    const { busy, liveEdit } = state.getState();
    if (busy === "updateLive" && followsRedraw(entry, liveEdit?.destination))
      return;
    stopTool();
    state.setState({
      toolError: { source: entry.source, message: errorMessage(err) },
    });
  }

  function tick() {
    const entry = current;
    if (!entry) return;
    const now = performance.now();
    if (entry.expires <= now) {
      // A broken transport must not block the next deliberate activation.
      acquiring = releasing = undefined;
      stopTool();
      state.setState({
        toolError: {
          source: entry.source,
          message: "The tool lost contact with the screen. Select it again.",
        },
      });
      return;
    }
    if (entry.tool.kind === "timer") {
      const seconds = Math.ceil((entry.tool.until - now) / 1000);
      if (seconds <= 0) return stopTool();
      const { activeTool } = state.getState();
      if (activeTool && seconds !== activeTool.seconds)
        state.setState({ activeTool: { ...activeTool, seconds } });
      if (entry.link) pointer.move([0.5, 0], { kind: "timer", seconds });
    } else if (entry.link && !entry.renewing && entry.expires - now < 1600) {
      // A renewal keeps the user's tool available without replaying the
      // last ping or leaving a stroke on the screen beyond its deadline.
      entry.renewing = true;
      void send({
        ...entry.link,
        action: "pointer",
        point: null,
        sample: { op: "renew" },
      })
        .then(
          () => {
            entry.expires = now + markLifetime;
          },
          (err) => fail(entry, err),
        )
        .finally(() => {
          entry.renewing = false;
        });
    }
  }

  async function acquire(entry: Activation) {
    try {
      // A rapid switch can cancel a request the host is still validating.
      // Let its conditional release finish before taking a new grant.
      if (acquiring) await acquiring;
      if (releasing) await releasing;
      if (current !== entry) return;
      if (entry.tool.kind === "timer" && entry.tool.until <= performance.now())
        return stopTool();
      const { epoch, revision, target } = entry.seen;
      const reply = await send({
        action: "beginTool",
        epoch,
        revision,
        target,
        tool: entry.tool.kind,
      });
      if (!reply.toolProof)
        throw new Error("Could not start the live tool. Select it again.");
      const link = { epoch, revision, target, proof: reply.toolProof };
      if (
        current !== entry ||
        !sameRevision(entry.seen, reply) ||
        !sameShow(entry.seen, reply) ||
        performance.now() >= entry.expires
      ) {
        release(link);
        if (current === entry) stopTool();
        return;
      }
      entry.link = link;
      pointer.bind(link, true, state.getState().toolColor);
      state.setState({
        activeTool: { tool: entry.tool, source: entry.source, ready: true },
      });
      if (entry.resume?.point && entry.tool.kind === "pointer")
        pointer.move(entry.resume.point);
      entry.resume = undefined;
      tick();
    } catch (err) {
      fail(entry, err);
    }
  }

  function requestGrant(entry: Activation) {
    const pending = acquire(entry).finally(() => {
      if (acquiring === pending) acquiring = undefined;
    });
    acquiring = pending;
  }

  function selectTool(tool?: LiveTool, monitorTarget?: number) {
    const source = monitorTarget === undefined ? "edit" : "monitor";
    if (!tool) return stopTool(source);
    const { status, liveEdit, uncertain, busy } = state.getState();
    if (!status || uncertain || (source === "monitor" && busy === "updateLive"))
      return;
    if (source === "edit" && (!liveEdit || liveEdit.destination !== undefined))
      return;
    const seen = commandStatus(status, monitorTarget);
    if (
      !seen ||
      seen.display !== "showing" ||
      liveRestriction(seen) ||
      screenAudience(seen).targets.some((s) => !s.presentationId) ||
      (seen.target === 0 &&
        new Set(screenAudience(seen).targets.map((s) => s.presentationId))
          .size !== 1) ||
      (tool.kind !== "pointer" && !seen.tableMarks)
    )
      return;
    stopTool();
    const entry: Activation = {
      tool,
      source,
      seen,
      origin: source === "edit" ? liveEdit?.origin : undefined,
      expires: performance.now() + markLifetime,
    };
    current = entry;
    state.setState({
      activeTool: { source, tool, ready: false },
      toolError: undefined,
    });
    interval = setInterval(tick, 500);
    requestGrant(entry);
  }

  state.subscribe((next, previous) => {
    const { status, uncertain, liveEdit, toolColor, busy } = next;
    const entry = current;
    if (
      !entry ||
      (status === previous.status &&
        liveEdit === previous.liveEdit &&
        busy === previous.busy &&
        uncertain === previous.uncertain &&
        toolColor === previous.toolColor)
    )
      return;
    const seen = status && commandStatus(status, entry.seen.target);
    const editing = entry.source === "edit";
    if (
      !seen ||
      uncertain ||
      (editing && (!liveEdit || liveEdit.origin !== entry.origin)) ||
      !sameShow(entry.seen, seen) ||
      (entry.tool.kind !== "pointer" && !seen.tableMarks)
    )
      return stopTool();
    // A grouped redraw can temporarily mix acknowledged and sending TVs.
    // Wait for our command's receipt before adopting any revision or proof.
    if (
      !editing &&
      busy === "updateLive" &&
      entry.redraw &&
      liveEdit === previous.liveEdit &&
      screenAudience(seen).targets.every(canAwaitScenePaint)
    )
      return;
    if (seen.display !== "showing" || liveRestriction(seen)) return stopTool();
    if (!sameRevision(entry.seen, seen)) {
      if (
        !liveEdit ||
        previous.busy !== "updateLive" ||
        previous.liveEdit?.origin !== liveEdit.origin ||
        previous.liveEdit.proof === liveEdit.proof ||
        !followsRedraw(entry, liveEdit.destination) ||
        (!editing && entry.redraw !== liveEdit.confirmed) ||
        (entry.tool.kind !== "pointer" && entry.tool.kind !== "timer")
      )
        return stopTool();
      if (entry.expires <= performance.now() || (!entry.link && !entry.resume))
        return stopTool();
      if (
        !editing &&
        entry.tool.kind === "timer" &&
        seen.sceneControls &&
        !entry.rotated
      )
        return stopTool();
      entry.redraw = undefined;
      if (entry.rotated) {
        const link = entry.rotated;
        if (link.epoch !== seen.epoch || link.revision !== seen.revision)
          return stopTool();
        entry.rotated = undefined;
        entry.seen = seen;
        entry.link = link;
        pointer.cancel();
        pointer.bind(link, true, toolColor);
        tick();
        return;
      }
      // The host retired the old grant with this picture. A second paint
      // can arrive before the first renewal. Keep only the latest approved
      // revision, the original expiry and the last stationary cursor.
      const resume = entry.resume ?? {
        point: toolFeedback.getState()?.point,
      };
      current = { ...entry, seen, link: undefined, renewing: false, resume };
      pointer.cancel();
      if (editing || entry.tool.kind !== "pointer")
        toolFeedback.setState(undefined, true);
      state.setState(({ activeTool }) => ({
        activeTool: activeTool && { ...activeTool, ready: false },
      }));
      requestGrant(current);
      return;
    }
    if (entry.link) pointer.bind(entry.link, true, toolColor);
  });

  return {
    prepareToolUpdate,
    toolFeedback,
    point(...args: Parameters<typeof pointer.move>) {
      // A pending monitor may clear a cursor on leave or blur but cannot
      // queue gestures against an unconfirmed picture or grant.
      if (
        current?.source === "monitor" &&
        args[0] &&
        (current.resume || state.getState().busy === "updateLive")
      )
        return;
      if (current?.resume && current.tool.kind === "pointer") {
        current.resume.point = args[0];
        if (!args[0]) toolFeedback.setState(undefined, true);
      } else pointer.move(...args);
    },
    stopTool,
    setTool: selectTool,
    togglePointer() {
      selectTool(
        current?.source === "edit" && current.tool.kind === "pointer"
          ? undefined
          : { kind: "pointer" },
      );
    },
    setToolColor(color: string) {
      if (/^#[0-9a-f]{6}$/i.test(color) && color !== state.getState().toolColor)
        state.setState({ toolColor: color });
    },
  };
}
