import {
  displayLabel,
  pendingCue,
  screenAudience,
} from "@/features/table/screen-status";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";

// "All screens" and a single selected TV are different choices even when
// only one TV is connected. A new pairing cannot inherit an old selection.
export function destinationKey(status: ScreenStatus | null) {
  return JSON.stringify([
    status?.epoch,
    status?.target ?? 1,
    screenAudience(status).targets.map((s) => [s.target, s.pairingRevision]),
  ]);
}

function confirmation(s: ScreenSummary) {
  if (s.display === "showing" || s.display === "blank") {
    return {
      revision: s.revision,
      title: s.title,
      sceneId: s.sceneId,
      variant: s.variant,
    };
  }
  return s.lastPaint;
}

// Only the GM receives these summaries. The last painted frame remains
// distinct from the proposed change during delivery or a failed clear.
export function displayRows(
  status: ScreenStatus | null,
  uncertain = false,
  updating = false,
) {
  return (status?.screens ?? [])
    .filter((s) => s.phase === "connected" || s.phase === "closing")
    .map((s) => {
      const last = confirmation(s);
      const active =
        !uncertain && s.phase === "connected" && s.display === "showing";
      const state =
        last?.sceneId == null || last.variant === undefined
          ? ""
          : last.variant
            ? "Live only"
            : "Saved";
      const selected =
        status?.target === 0 || (status?.target ?? 1) === s.target;
      const pending = s.display === "sending" || (selected && updating);
      return {
        key: [status?.epoch, s.target, s.pairingRevision, s.revision].join("/"),
        label: "Screen " + s.target,
        target: s.target,
        selected,
        active,
        state,
        confirmed:
          last?.title ??
          s.lastConfirmed ??
          (last ? "Blank" : "No confirmation"),
        revision: last?.revision,
        sceneId: last?.sceneId,
        proposal: s.display === "sending" ? s.title : null,
        pendingCue: uncertain ? undefined : pendingCue(s),
        status: uncertain
          ? "Unconfirmed"
          : pending
            ? "Sending…"
            : displayLabel(s),
      };
    });
}

export type DisplayRow = ReturnType<typeof displayRows>[number];

export function onScreens(rows: DisplayRow[], id: string) {
  return rows
    .filter((s) => s.active && s.sceneId === id)
    .map((s) => s.label + (s.state ? " · " + s.state : ""))
    .join(", ");
}
