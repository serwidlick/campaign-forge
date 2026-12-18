import { useState } from "react";
import { useStore } from "zustand";
import { SceneAlert } from "@/features/scenes/SceneAlert";
import type { ScreenSummary } from "@/lib/types";
import { displayLabel, soundTestRunning } from "./screen-status";
import type { EmergencyFailure } from "./screen-session";
import type { Controller } from "./use-playback";

function report(tv: ScreenSummary, blank: boolean) {
  if (blank) return displayLabel(tv);
  if (soundTestRunning(tv)) return "Sound test running";
  if (tv.pendingPlayback) return "Switch pending";
  if (tv.playback?.stopped && tv.playback.status === "buffering")
    return "Audio stop pending";
  if (tv.playback?.hasAudio && !tv.playback.stopped)
    return "Audio still enabled";
  return "No active audio";
}

function FailedAction({
  controller,
  failure,
}: {
  controller: Controller;
  failure: EmergencyFailure;
}) {
  const status = useStore(controller.state, (s) => s.status);
  const uncertain = useStore(controller.state, (s) => s.uncertain);
  const [checkState, setCheckState] = useState<"idle" | "checking" | "checked">(
    "idle",
  );
  if (status?.epoch !== failure.epoch) return null;
  const blank = failure.action === "blank";
  const names = failure.screens.map((s) => "Screen " + s.target).join(", ");
  // A check is read-only. Never repeat an emergency command against a
  // replacement TV or a different Show when a receipt was delayed.
  async function check() {
    setCheckState("checking");
    await controller.poll();
    setCheckState("checked");
  }
  return (
    <SceneAlert
      inline
      message={
        <>
          <strong>{names}</strong> · {failure.message}
          <button
            type="button"
            className="ml-2 min-h-7 rounded border border-ink-600 px-2 text-ink-100 hover:bg-ink-800"
            onClick={() => void check()}
            disabled={checkState === "checking"}
          >
            {checkState === "checking" ? "Checking…" : "Check screens"}
          </button>
          {checkState === "checked" && (
            <span role="status" className="mt-1 block text-ink-200">
              {uncertain
                ? "The host is unavailable. Check the TVs directly."
                : failure.screens.map(({ target, pairingRevision }) => {
                    const tv = status.screens.find((s) => s.target === target);
                    const detail =
                      !tv ||
                      tv.phase !== "connected" ||
                      tv.pairingRevision !== pairingRevision
                        ? "Connection changed. Check the previous TV."
                        : report(tv, blank);
                    return (
                      <span className="block" key={target}>
                        Screen {target} · {detail}
                      </span>
                    );
                  })}
            </span>
          )}
        </>
      }
      dismissLabel={
        "Dismiss " + (blank ? "blank" : "stop audio") + " warning for " + names
      }
      dismiss={() =>
        controller.state.setState((s) => ({
          emergencyFailures: s.emergencyFailures.filter(
            (f) => f.id !== failure.id,
          ),
          ...(s.error === failure.message && { error: null }),
        }))
      }
    />
  );
}

export function EmergencyWarnings({ controller }: { controller: Controller }) {
  const failures = useStore(controller.state, (s) => s.emergencyFailures);
  const previous = useStore(controller.state, (s) =>
    s.checkPreviousScreen ? s.previousTargets : undefined,
  );
  return (
    <>
      {failures?.map((failure) => (
        <FailedAction
          key={failure.id}
          controller={controller}
          failure={failure}
        />
      ))}
      {previous && (
        <SceneAlert
          inline
          tone="warning"
          message={`Check ${previous.map((t) => "Screen " + t).join(", ")}. The previous TV may still show the last frame.`}
          dismissLabel="Dismiss previous TV warning"
          dismiss={() =>
            controller.state.setState({ checkPreviousScreen: false })
          }
        />
      )}
    </>
  );
}
