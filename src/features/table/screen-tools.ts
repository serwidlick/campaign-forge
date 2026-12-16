import { createStore } from "zustand/vanilla";
import type { Scene } from "@/features/scenes/model";
import { errorMessage } from "@/lib/tauri";
import type { ScreenStatus } from "@/lib/types";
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
  resume?: { point?: [number, number] | null };
  expires: number;
  renewing?: boolean;
};

function sameShow(a: ScreenStatus, b: ScreenStatus) {
  return (
    sameDisplays(a, b) &&
    screenAudience(a).targets.every((s) =>
      screenAudience(b).targets.some(
        (t) => s.target === t.target && s.presentationId === t.presentationId,
      ),
    )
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
        if (entry?.seen.markOwnership && entry.link?.proof === sample.proof)
          fail(entry, err);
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
    if (entry.seen.markOwnership) {
      pointer.cancel();
      if (entry.link) release(entry.link);
    } else pointer.bind(null);
    toolFeedback.setState(undefined, true);
    state.setState({ activeTool: undefined });
  }

  function fail(entry: Activation, err: unknown) {
    if (entry !== current) return;
    // A sample can cross this editor's own new picture on its way to
    // the TV. The update reply either rebinds it or stops the edit.
    if (entry.source === "edit" && state.getState().busy === "updateLive")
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
    if (entry.seen.markOwnership && entry.expires <= now) {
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
    if (!entry.link) return;
    if (entry.tool.kind === "timer") {
      const seconds = Math.ceil((entry.tool.until - now) / 1000);
      if (seconds <= 0) return stopTool();
      const { activeTool } = state.getState();
      if (activeTool && seconds !== activeTool.seconds)
        state.setState({ activeTool: { ...activeTool, seconds } });
      pointer.move([0.5, 0], { kind: "timer", seconds });
    } else if (
      entry.seen.markOwnership &&
      !entry.renewing &&
      entry.expires - now < 1600
    ) {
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
      const { epoch, revision, target } = entry.seen;
      const reply = await send({
        action: "beginTool",
        epoch,
        revision,
        target,
        tool: entry.tool.kind,
      });
      if (!reply.toolProof)
        throw new Error("Update the table host to use live tools.");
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
      pointer.bind(link, true, state.getState().toolColor, true);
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
    const { status, liveEdit, uncertain, toolColor } = state.getState();
    if (!status || uncertain) return;
    if (source === "edit" && (!liveEdit || liveEdit.destination !== undefined))
      return;
    const seen = commandStatus(status, monitorTarget);
    if (
      !seen ||
      seen.display !== "showing" ||
      liveRestriction(seen) ||
      (seen.markOwnership &&
        seen.target === 0 &&
        new Set(screenAudience(seen).targets.map((s) => s.presentationId))
          .size !== 1) ||
      (tool.kind !== "pointer" && !seen.tableMarks) ||
      (source === "monitor" && !seen.markOwnership)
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
      activeTool: { source, tool, ready: !seen.markOwnership },
      toolError: undefined,
    });
    if (seen.markOwnership) {
      interval = setInterval(tick, 500);
      requestGrant(entry);
    } else if (liveEdit) {
      // An older host understands only the editor's live picture proof.
      const { epoch, revision, target } = seen;
      entry.link = { epoch, revision, target, proof: liveEdit.proof };
      pointer.bind(entry.link, true, toolColor);
      if (tool.kind === "timer") {
        interval = setInterval(tick, 500);
        tick();
      }
    }
  }

  state.subscribe(({ status, uncertain, liveEdit, toolColor }, previous) => {
    const entry = current;
    if (
      !entry ||
      (status === previous.status &&
        liveEdit === previous.liveEdit &&
        uncertain === previous.uncertain &&
        toolColor === previous.toolColor)
    )
      return;
    const seen = status && commandStatus(status, entry.seen.target);
    const editing = entry.source === "edit";
    if (
      !seen ||
      uncertain ||
      seen.display !== "showing" ||
      liveRestriction(seen) ||
      (editing && (!liveEdit || liveEdit.origin !== entry.origin)) ||
      !sameShow(entry.seen, seen) ||
      (entry.tool.kind !== "pointer" && !seen.tableMarks)
    )
      return stopTool();
    if (!sameRevision(entry.seen, seen)) {
      if (
        !editing ||
        !liveEdit ||
        previous.liveEdit?.proof === liveEdit.proof ||
        (entry.tool.kind !== "pointer" && entry.tool.kind !== "timer")
      )
        return stopTool();
      if (seen.markOwnership) {
        if (
          entry.expires <= performance.now() ||
          (!entry.link && !entry.resume)
        )
          return stopTool();
        // The host retired the old grant with this picture. A second paint
        // can arrive before the first renewal. Keep only the latest approved
        // revision, the original expiry and the last stationary cursor.
        const resume = entry.resume ?? {
          point: toolFeedback.getState()?.point,
        };
        current = { ...entry, seen, link: undefined, renewing: false, resume };
        pointer.cancel();
        toolFeedback.setState(undefined, true);
        state.setState(({ activeTool }) => ({
          activeTool: activeTool && { ...activeTool, ready: false },
        }));
        requestGrant(current);
        return;
      }
      entry.seen = seen;
      entry.link = {
        epoch: seen.epoch,
        target: seen.target,
        revision: seen.revision,
        proof: liveEdit.proof,
      };
    }
    if (entry.link)
      pointer.bind(entry.link, true, toolColor, !!seen.markOwnership);
  });

  return {
    toolFeedback,
    point(...args: Parameters<typeof pointer.move>) {
      if (current?.resume && current.tool.kind === "pointer")
        current.resume.point = args[0];
      else pointer.move(...args);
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
