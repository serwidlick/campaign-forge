import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/Button";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { RoutingSummary } from "@/features/scenes/MediaDestinations";
import { usePreviewReady } from "@/features/scenes/presentation/use-preview-ready";
import { PreviewFrames } from "@/features/scenes/presentation/PreviewFrames";
import { ClockLoss, SaveLiveScene } from "./SaveLiveScene";
import { screenNames } from "./now-playing-screens";
import type { ShowCue } from "./use-show-cue";

export function SwitchReview({
  controller,
  review,
}: {
  controller: ShowCue["controller"];
  review: NonNullable<ShowCue["reviewing"]>;
}) {
  const { preview, finish } = review;
  const { scene, targets, routing, copies } = preview;
  const destination = screenNames(targets.map((s) => s.target));
  const paint = usePreviewReady(preview, targets);
  const [stale, setStale] = useState(false);
  const busy = useStore(controller.state, (s) => !!s.busy);
  useEffect(() => {
    const check = window.setInterval(() => {
      if (!preview.valid()) setStale(true);
    }, 400);
    return () => {
      window.clearInterval(check);
    };
  }, [preview]);
  const cancel = () => finish("cancel");
  return (
    <SceneDialog
      wide
      title={"Private preview for " + destination}
      close={cancel}
    >
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-[3_1_30rem] space-y-3">
          <PreviewFrames
            scene={scene}
            report={paint.report}
            library={preview.library}
            data={preview.preview.data!}
            targets={targets}
            poster={routing?.poster}
          />
        </div>
        <div className="min-w-0 flex-[1_1_14rem] space-y-3 text-sm">
          <h3 className="font-semibold break-words text-ink-100">
            {scene.name}
          </h3>
          <p className="text-xs text-ink-300">
            The current scene keeps playing until you choose Show.
          </p>
          {preview.preview.reviewRequired && (
            <p className="text-amber-200">
              Check the picture carefully. It includes material from private
              pages.
            </p>
          )}
          {preview.preview.wholeBody && (
            <p className="text-amber-200">
              A handout shows its entire body. Check every word before showing.
            </p>
          )}
          {preview.routeChange && (
            <p className="text-amber-200">
              Sound destinations change for this scene. Check the speakers
              below.
            </p>
          )}
          {routing && (
            <RoutingSummary scene={scene} targets={targets} route={routing} />
          )}
          {copies.map((s) => {
            const group = targets.filter((t) => t.variant === s.variant);
            return (
              <div
                key={s.variant}
                className="space-y-2 rounded-lg border border-amber-400/40 p-3"
              >
                <p className="text-amber-200">
                  Replacing {screenNames(group.map((t) => t.target))} removes
                  the last live copy of “{s.title || "Untitled scene"}”.
                </p>
                <SaveLiveScene
                  controller={controller}
                  screens={group}
                  disabled={stale}
                  onSaved={() => finish("refresh")}
                />
              </div>
            );
          })}
          <ClockLoss controller={controller} screens={targets} />
          {preview.pendingRoll && (
            <p className="text-amber-200">
              The private roll will be discarded.
            </p>
          )}
          {stale && (
            <p role="alert" className="text-amber-200">
              The scene or its screens changed. Cancel and review a fresh
              preview.
            </p>
          )}
        </div>
      </div>
      <footer className="sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 bg-ink-900 px-5 py-3">
        <Button variant="ghost" data-scene-focus onClick={cancel}>
          Cancel
        </Button>
        <Button
          disabled={busy || stale || !paint.ready}
          onClick={() => paint.ready && finish("show")}
        >
          {copies.length
            ? "Show without saving"
            : preview.pendingRoll
              ? "Show and discard roll"
              : preview.resetting
                ? "Show and reset clocks"
                : "Show on " + destination}
        </Button>
      </footer>
    </SceneDialog>
  );
}
