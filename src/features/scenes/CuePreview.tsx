import { Eye, Square } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { createVisualTrial } from "../../../src-tauri/web/screen-cues.js";
import { EffectStill } from "./effects/EffectStill";
import { useEffectBackdrop } from "./effects/use-effect-library";
import { choice } from "./scene-style";
import type { PreviewTrials } from "./use-visual-trial";

function TrialSurface({ trial }: { trial: PreviewTrials }) {
  const container = useRef<HTMLDivElement>(null);
  const renderer = useRef<ReturnType<typeof createVisualTrial>>(undefined);
  const failed = useEffectEvent(trial.failed);
  useLayoutEffect(() => {
    const surface = createVisualTrial(container.current!, failed);
    renderer.current = surface;
    return () => surface.clear();
  }, []);
  useLayoutEffect(() => {
    renderer.current?.update(trial.visual);
  }, [trial.visual]);
  return (
    <div
      ref={container}
      aria-hidden
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    />
  );
}

export function CuePreview({
  artVersion,
  trial,
  children,
}: {
  artVersion: number;
  trial: PreviewTrials;
  children: ReactNode;
}) {
  const { scene, active, pending, running, problem } = trial;
  const backdrop = useEffectBackdrop(scene, trial.campaignId, artVersion);
  const label = pending.length
    ? "Checking shared sources…"
    : active.length === 1
      ? active[0]!.cue.name
      : active.length + " cues";
  const ratio = scene.canvas[0] / scene.canvas[1];
  return (
    <div className="space-y-2 bg-ink-900 p-3 pb-1">
      <div className="flex justify-center overflow-hidden rounded-lg border border-ink-700/70 bg-black">
        <div
          aria-label="Cue preview"
          className="relative w-full overflow-hidden"
          style={{
            aspectRatio: String(ratio),
            maxWidth: "calc(25dvh * " + ratio + ")",
          }}
        >
          {backdrop ? (
            <img
              className="absolute size-full object-contain"
              alt=""
              src={"data:image/png;base64," + backdrop}
            />
          ) : (
            <EffectStill />
          )}
          {active.length > 0 && <TrialSurface trial={trial} />}
          {children}
        </div>
      </div>
      <div className="flex min-h-7 items-center gap-2 text-xs text-ink-300">
        <Eye size={14} aria-hidden className="shrink-0" />
        <span className="truncate">
          {running
            ? label + " · Private & silent"
            : (backdrop ? "Current scene" : "Sample artwork") +
              " · Private preview"}
        </span>
        {running && (
          <button
            className={choice + " ml-auto"}
            onClick={trial.stopAll}
            aria-label="Stop all private cues"
          >
            <Square size={12} />
            Stop all
          </button>
        )}
      </div>
      {problem && (
        <p role="alert" className="text-xs whitespace-pre-line text-amber-300">
          {problem}
        </p>
      )}
    </div>
  );
}
