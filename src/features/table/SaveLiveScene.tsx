import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/Button";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import type { ScreenSummary } from "@/lib/types";
import { useCampaignStore } from "@/stores/campaign-store";
import { countdownText } from "../../../src-tauri/web/screen-display.js";
import { clocksAtRisk, screenNames } from "./now-playing-screens";
import { confirmedLiveCopy, samePaint } from "./screen-status";
import type { Controller } from "./use-playback";
import { useVerifiedCopies } from "./use-verified-copies";

type Props = { controller: Controller; screens: ScreenSummary[] };

export function ClockLoss({ controller, screens }: Props) {
  const epoch = useStore(controller.state, (s) => s.status?.epoch);
  const [now, setNow] = useState(() =>
    epoch ? controller.hostNow(epoch) : undefined,
  );
  const running = screens.some((s) =>
    s.countdowns?.some((c) => c.untilMs != null),
  );
  useEffect(() => {
    if (!epoch || !running) return;
    const timer = window.setInterval(
      () => setNow(controller.hostNow(epoch)),
      500,
    );
    return () => window.clearInterval(timer);
  }, [epoch, controller, running]);
  const clocks = clocksAtRisk(screens, now);
  if (!clocks.length) return null;
  return (
    <div className="space-y-1 text-xs text-amber-200">
      <p>Showing a new scene resets these clocks, even after saving a copy.</p>
      {clocks.map((c) => (
        <p className="tabular-nums" key={c.target + "-" + c.id}>
          Screen {c.target} · Countdown {c.number} ·{" "}
          {c.untilMs == null
            ? countdownText(c.remainingMs) + " paused"
            : typeof now === "number"
              ? countdownText(Math.max(0, c.untilMs - now)) + " remaining"
              : "running"}
        </p>
      ))}
    </div>
  );
}

function SaveCopy({
  controller,
  screens,
  disabled,
  onSaved,
  saved,
}: Props & { disabled: boolean; onSaved?: () => void; saved: boolean }) {
  const [copy, setCopy] = useState<{
    source: ScreenSummary;
    epoch: string;
    name: string;
  }>();
  const [problem, setProblem] = useState("");
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const { status, busy, uncertain } = useStore(controller.state);
  const first = screens[0]!;
  const valid =
    !!copy &&
    !!status &&
    !uncertain &&
    status.epoch === copy.epoch &&
    status.screens.some(
      (s) =>
        samePaint(s, copy.source) &&
        confirmedLiveCopy(s) &&
        s.variant === copy.source.variant &&
        s.presentationId === copy.source.presentationId,
    );
  const saving = busy === "preserve";
  const label = screenNames(screens.map((s) => s.target));
  async function confirm() {
    if (!copy || !status || !campaignId || !valid || busy || !copy.name.trim())
      return;
    setProblem("");
    const success = await controller.saveLiveScene(
      status,
      copy.source,
      campaignId,
      copy.name,
    );
    if (!success) {
      setProblem(
        controller.state.getState().error ??
          "Save unconfirmed. Check the screens and scene library.",
      );
      return;
    }
    setCopy(undefined);
    onSaved?.();
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled || !!busy || !campaignId || !status || uncertain}
        title={"Save the confirmed copy on " + label}
        className="shrink-0 rounded border border-ink-700 px-2 py-1.5 text-xs text-ink-200 enabled:hover:bg-ink-800 disabled:opacity-50"
        onClick={() => {
          if (!status) return;
          setProblem("");
          setCopy({
            source: first,
            epoch: status.epoch,
            name:
              Array.from(first.title || "Scene")
                .slice(0, 153)
                .join("") + " (copy)",
          });
        }}
      >
        {saved ? "Save another copy" : "Save as new scene"}
      </button>
      {copy && (
        <SceneDialog title="Save as new scene" close={() => setCopy(undefined)}>
          <p>
            {label} · {copy.source.title || "Untitled scene"}
          </p>
          <label className="flex flex-col gap-1 text-xs">
            Scene name
            <input
              data-scene-focus
              value={copy.name}
              disabled={saving}
              maxLength={160}
              className="min-w-0 rounded border border-ink-700 bg-ink-950 px-2 py-2 text-sm"
              onChange={(e) => setCopy({ ...copy, name: e.target.value })}
            />
          </label>
          <p className="text-xs text-ink-300">
            Saves the confirmed layers, progress and public dice. Clocks start
            stopped. Private rolls, active effects, marks and live sound
            adjustments stay out of the copy. The queue keeps its original
            scene.
          </p>
          {(!valid || problem) && (
            <p role="alert" className="text-amber-200">
              {!valid
                ? "The picture changed. Check the screens before saving."
                : problem}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setCopy(undefined)}>
              Cancel
            </Button>
            <Button
              disabled={!valid || !!busy || !copy.name.trim()}
              onClick={() => void confirm()}
            >
              {saving ? "Saving…" : "Save copy"}
            </Button>
          </div>
        </SceneDialog>
      )}
    </>
  );
}

/** Keep a recovery path even when no playlist is available. */
export function SaveLiveScene({
  controller,
  screens,
  disabled,
  onSaved,
  verified,
}: Props & { disabled: boolean; onSaved?: () => void; verified?: string[] }) {
  const checked = useVerifiedCopies(controller, !onSaved && !verified);
  const groups = new Map<string, ScreenSummary[]>();
  for (const s of screens) {
    if (!s.variant || !confirmedLiveCopy(s)) continue;
    const group = groups.get(s.variant) ?? [];
    group.push(s);
    groups.set(s.variant, group);
  }
  return Array.from(groups, ([variant, group]) => (
    <SaveCopy
      key={variant}
      controller={controller}
      screens={group}
      disabled={disabled}
      onSaved={onSaved}
      saved={(verified ?? checked).includes(variant)}
    />
  ));
}
