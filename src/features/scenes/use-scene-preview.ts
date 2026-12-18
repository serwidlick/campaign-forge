import { useLayoutEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { switchLoss } from "@/features/table/now-playing-screens";

import type { createScreenController } from "@/features/table/screen-controller";
import { errorMessage, sceneCommand, storage } from "@/lib/tauri";
import type {
  DiskChanges,
  PagedScreenSource,
  PlaybackRouting,
  ScreenSource,
  ScreenStatus,
} from "@/lib/types";
import { anyDetails } from "./map-details";
import { previewRevision, type Library, type Scene } from "./model";

type Render = { data: string; wholeBody: boolean };
type Review = {
  scene: Scene;
  revision: string;
  source?: ScreenSource;
  loss?: string;
  savedCopy?: boolean;
  privateCopy?: Render;
};

const changed = {
  error: "The campaign changed. Preview this scene again before showing it.",
};

/** Whether a change on disk can alter what a preview of this scene showed. */
export function changesPreview(changes: DiskChanges, scene: Scene) {
  return (
    changes.listChanged ||
    changes.campaignChanged ||
    !!scene.visualCues?.some(
      (cue) =>
        cue.kind === "portrait" &&
        cue.sourceId &&
        changes.elementIds.includes(cue.sourceId),
    ) ||
    scene.items.some(
      (i) =>
        !i.hidden &&
        i.sourceId &&
        (changes.elementIds.includes(i.sourceId) ||
          // Linked names, permissions and public initiative can change
          // even when the referring file is untouched.
          (changes.elementIds.length > 0 &&
            (i.kind === "handout" ||
              i.kind === "initiative" ||
              i.kind === "battle" ||
              (i.kind === "map" && anyDetails(i.annotations))))),
    )
  );
}

/** A paged clue or handout can belong to many drafts. Keep the exact draft and
 * request that opened the dialog, even while waiting for the host to render. */
export function useScenePreview(
  controller: ReturnType<typeof createScreenController>,
  scene: Scene,
  library: Library,
  pageSource: PagedScreenSource | undefined,
  offline = false,
) {
  const [result, setResult] = useState<Review | { error: string } | null>(null);
  const review = result && "scene" in result ? result : null;
  const preview = useStore(controller.state, (state) => state.preview);
  const loading = useStore(
    controller.state,
    (state) => state.busy === "preview",
  );
  const approved =
    review?.source && preview?.source === review.source ? preview : null;
  const pages = approved && !approved.source.scene ? approved : null;

  // No library scans while moving layers. An unrelated refresh (including
  // saving another live copy) can keep the current approval.
  const revision = useMemo(
    () => review && previewRevision(scene, library),
    [review, scene, library],
  );
  if (
    review &&
    (offline ||
      review.scene !== scene ||
      (review.source?.id && review.source.id !== pageSource?.id) ||
      (review.source?.message &&
        review.source.message !== pageSource?.message) ||
      (review.source && !loading && !approved))
  ) {
    setResult(null);
  } else if (review && revision !== review.revision) {
    setResult(changed);
  }

  useLayoutEffect(() => {
    if (!review) return;
    let active = true;
    const unlisten = storage.onFilesChanged((changes) => {
      if (!active) return;
      const recheck =
        review.savedCopy &&
        changes.scenesChanged &&
        controller.state.getState().busy !== "preserve";
      if (!recheck && !changesPreview(changes, review.scene)) return;
      if (review.source) controller.dismissPreview(review.source);
      setResult(changed);
    });
    return () => {
      active = false;
      if (review.source) controller.dismissPreview(review.source);
      void unlisten.then((stop) => stop());
    };
  }, [controller, review]);

  async function request(
    status: ScreenStatus | null,
    asPages: boolean,
    routing?: PlaybackRouting,
  ) {
    if (offline) return;
    let source: ScreenSource | undefined;
    if (asPages) {
      if (!status || !pageSource) return;
      source = { ...pageSource };
    } else if (status) {
      source = { scene, ...(routing && { routing }) };
    }
    const loss = status && switchLoss(status, status.target);
    const saved = controller.state.getState().preserved;
    const next = {
      scene,
      source,
      loss: loss?.key,
      savedCopy: loss?.copies.some(
        (s) => s.variant && saved.includes(s.variant),
      ),
      revision: previewRevision(scene, library),
    };
    setResult(next);
    if (status && source) {
      await controller.run(status, { action: "preview", source });
      return;
    }
    try {
      const privateCopy = await sceneCommand<Render>({
        action: "render",
        scene,
      });
      setResult((current) =>
        current === next ? { ...next, privateCopy } : current,
      );
    } catch (err) {
      setResult((current) =>
        current === next ? { error: errorMessage(err) } : current,
      );
    }
  }

  return {
    request,
    dismiss: () => setResult(null),
    problem: result && "error" in result ? result.error : null,
    preparing:
      review && !approved && !review.privateCopy
        ? review.source && !review.source.scene
          ? "pages"
          : "preview"
        : null,
    loss: review?.loss,
    frame: approved ?? review?.privateCopy,
    approved,
    pages,
  };
}
