import { useEffect, useState } from "react";
import { sceneThumbnails } from "@/features/scenes/thumbnail-queue";
import { sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import type { Controller } from "./use-playback";

/**
 * The saved scene that is playing, as the library thumbnail renders it. The
 * host renders it only while that saved revision is current, so a live copy
 * or a changed scene shows the name in the frame. Nothing is kept after
 * closing.
 */
export function ScenePreview({
  controller,
  sceneId,
  revision,
  name,
}: {
  controller: Controller;
  sceneId: string;
  revision?: string | null;
  name: string;
}) {
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const key = [campaignId, sceneId, revision].join("\n");
  const [image, setImage] = useState<{ key: string; data: string }>();
  useEffect(() => {
    if (!campaignId || !sceneId || !revision) return;
    return sceneThumbnails({
      idle: () => {
        const screen = controller.state.getState();
        return !screen.busy && !screen.liveEdit && !document.hidden;
      },
      read: () =>
        sceneCommand<{ data: string }>({
          action: "thumbnail",
          // Half size rather than the library row's eighth, as it is shown large.
          size: "preview",
          id: sceneId,
          campaignId,
          revision,
        }).then((r) => r.data),
      ready: (data) => setImage({ key, data }),
    });
  }, [controller, campaignId, sceneId, revision, key]);
  const shown = image?.key === key ? image.data : undefined;
  // The frame keeps its place without a preview, so the controls never jump.
  return (
    <div className="relative flex aspect-video min-h-40 flex-1 items-center justify-center overflow-hidden rounded-lg border border-ink-700 bg-ink-900 @min-[46rem]/now:aspect-auto">
      {shown ? (
        <img
          className="absolute inset-0 size-full object-contain"
          alt={"Preview of " + name}
          draggable={false}
          src={"data:image/png;base64," + shown}
        />
      ) : (
        <span className="px-4 text-center text-ink-400">{name}</span>
      )}
    </div>
  );
}
