import { useLayoutEffect, useState } from "react";
import { useStore } from "zustand";
import type { ScreenSummary } from "@/lib/types";
import { LiveTools } from "@/features/scenes/LiveTools";
import { MarkSurface } from "@/features/scenes/MarkSurface";
import { screenAudience } from "./screen-status";
import type { Controller } from "./use-playback";

function unavailable(s: ScreenSummary) {
  const name = "Screen " + s.target;
  if (s.pendingPlayback) return name + " is preparing a new Show.";
  if (
    s.phase !== "connected" ||
    s.display !== "showing" ||
    s.playback?.interrupted
  )
    return "Wait for " + name + " to confirm the picture.";
  if (s.liveEligibility === "poster") return name + " is showing a poster.";
  if (s.liveEligibility === "wholeBody")
    return name + " is showing a whole handout.";
  if (s.sceneId == null || s.liveEligibility !== "ready")
    return "Live tools need a confirmed scene.";
}

/** Watching and sending are independent. Default to the watched TV and
 * remember an explicit group only while its exact membership is unchanged. */
export function useMonitorTools(
  controller: Controller,
  screen: ScreenSummary | undefined,
  ready: boolean,
  painting: boolean,
  previewing: boolean,
) {
  const status = useStore(controller.state, (s) => s.status);
  const uncertain = useStore(controller.state, (s) => s.uncertain);
  const activeTool = useStore(controller.state, (s) =>
    s.activeTool?.source === "monitor" ? s.activeTool : undefined,
  );
  const feedback = useStore(controller.toolFeedback, (s) =>
    activeTool ? s : undefined,
  );
  const [group, setGroup] = useState<string>();
  const { screens } = screenAudience(status);
  const viewed = screens.find((s) => s.target === screen?.target);
  const version = JSON.stringify([
    status?.epoch,
    screen?.target,
    screens.map((s) => [s.target, s.pairingRevision, s.presentationId]),
  ]);
  const all = group === version;
  const target = all ? 0 : screen?.target;
  // Leave Stop timer and its dismissal handlers mounted across our paint.
  // No other gesture can start until the new preview has caught up.
  const keepTimer =
    (painting || previewing) && activeTool?.tool.kind === "timer";
  const blocked = screens.find(
    (s) =>
      unavailable(s) ||
      !s.presentationId ||
      s.presentationId !== viewed?.presentationId,
  );
  const reason =
    screen && viewed && viewed.presentationId
      ? (unavailable(viewed) ??
        ((!ready && !keepTimer) ||
        uncertain ||
        screen.revision !== viewed.revision ||
        screen.pairingRevision !== viewed.pairingRevision
          ? "Waiting for the live picture."
          : all && blocked
            ? (unavailable(blocked) ??
              "Screen " + blocked.target + " cannot join this tool.")
            : undefined))
      : "Live tools need a connected screen showing a scene.";
  const enabled = !reason && target !== undefined;
  // Keep the toolbar in place while a new Show buffers or its picture
  // catches up. A pending picture must never accept a gesture.
  const refreshing =
    viewed?.presentationId &&
    !uncertain &&
    !viewed.playback?.interrupted &&
    (viewed.pendingPlayback ||
      viewed.display === "sending" ||
      (!ready && !unavailable(viewed)));
  useLayoutEffect(() => {
    if (!enabled) controller.stopTool("monitor");
  }, [controller, enabled]);
  const label = all ? "all screens" : "Screen " + screen?.target;
  const toolbar = screen && (
    <div className="@container/tools shrink-0">
      {/* Keep the live picture the same size while waiting for confirmation. */}
      <div className="grid grid-cols-1 justify-center justify-items-center items-center gap-x-2 gap-y-1 text-xs text-ink-300 @min-[24.5rem]/tools:grid-cols-[8.5rem_15.5rem] @min-[32rem]/tools:grid-cols-[8.5rem_23rem]">
        {screens.length > 1 ? (
          <select
            aria-label="Tool destination"
            className="h-8 w-34 rounded-md border border-ink-700 bg-ink-900 px-1 text-xs text-ink-200"
            value={all ? "all" : "one"}
            onChange={(event) => {
              controller.stopTool("monitor");
              setGroup(event.target.value === "all" ? version : undefined);
            }}
          >
            <option value="one">Tools on Screen {screen.target}</option>
            <option value="all" disabled={!!blocked}>
              Tools on all screens
              {blocked ? " · check Screen " + blocked.target : ""}
            </option>
          </select>
        ) : (
          <span className="flex h-8 items-center">Tools on {label}</span>
        )}
        {enabled || previewing || refreshing ? (
          <div className="contents inert:*:opacity-50" inert={!enabled}>
            <LiveTools
              key={viewed?.presentationId}
              controller={controller}
              monitorTarget={target}
              disableDrawing={!ready}
              label={label}
              marks={
                all ? screens.every((s) => s.tableMarks) : !!viewed?.tableMarks
              }
            />
          </div>
        ) : (
          <span role="status" className="flex h-8.5 items-center text-center">
            {reason}
          </span>
        )}
      </div>
    </div>
  );
  return {
    toolbar,
    retainingTimer: enabled && keepTimer,
    active: enabled && !!activeTool && activeTool.tool.kind !== "timer",
    surface: enabled && ready && (
      <MarkSurface controller={controller} source="monitor" />
    ),
    feedback: enabled ? feedback : undefined,
  };
}
