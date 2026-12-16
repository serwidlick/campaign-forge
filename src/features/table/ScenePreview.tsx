import { useContext, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { SceneCanvas } from "@/features/scenes/SceneCanvas";
import { SceneScreens } from "@/features/scenes/screen-context";
import { sceneThumbnails } from "@/features/scenes/thumbnail-queue";
import { sceneCommand } from "@/lib/tauri";
import { useCampaignStore } from "@/stores/campaign-store";
import { LiveSceneFrame } from "./LiveSceneFrame";
import { useLiveMap } from "./use-live-map";
import { useLivePicture } from "./use-live-picture";
import type { Controller } from "./use-playback";

/** The saved scene's half-size library thumbnail, while it is current. */
function useSavedThumbnail(
  controller: Controller,
  sceneId: string,
  revision?: string | null,
) {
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
  return image?.key === key ? image.data : undefined;
}

/**
 * Show the host's confirmed frame and, on the campaign computer, its muted
 * video layers. Only a gesture on a map starts a live edit.
 */
export function ScenePreview({
  controller,
  sceneId,
  revision,
  name,
  targets,
}: {
  controller: Controller;
  sceneId: string;
  revision?: string | null;
  name: string;
  /** The screens playing this scene. */
  targets?: number[];
}) {
  const offline = !!useContext(SceneScreens)?.offline;
  const status = useStore(controller.state, (s) => s.status);
  const screens = (status?.screens ?? []).filter((s) =>
    targets?.includes(s.target),
  );
  const screen =
    screens.find((s) => s.display === "showing" && !s.playback?.interrupted) ??
    screens.find((s) => s.display === "showing") ??
    screens[0];
  const [busy, setBusy] = useState(false);
  const { picture, fallback, stale } = useLivePicture(
    controller,
    status,
    screen,
    sceneId,
    busy,
  );
  const thumbnail = useSavedThumbnail(
    controller,
    sceneId,
    fallback && !screen?.variant ? revision : undefined,
  );
  const map = useLiveMap({
    controller,
    targets,
    base: picture?.scene,
    offline,
  });
  const paused = map.moving || map.starting;
  if (paused !== busy) setBusy(paused);
  const { item, scene } = map;
  // The live copy, not a private or newer library draft, identifies these
  // imports. The same host layer command rechecks every image before use.
  const sources = useMemo(() => {
    const ids = new Set(
      picture?.scene.items.flatMap((i) =>
        i.kind === "image" && !i.hidden && i.sourceId ? [i.sourceId] : [],
      ),
    );
    return {
      ...map.sources,
      image: Array.from(ids, (id) => ({ id, name: "Image", available: true })),
    };
  }, [map.sources, picture]);
  const disabled = stale || map.foreign || offline || !targets?.length;
  const frame = (
    <LiveSceneFrame
      picture={picture}
      thumbnail={thumbnail}
      name={name}
      playback={screen?.playback}
      now={() =>
        status && !offline ? controller.hostNow(status.epoch) : undefined
      }
    />
  );
  return (
    // The placeholder and live canvas share a footprint, including room
    // for the map toolbar when it arrives on a compact display.
    <div className="relative flex min-h-[13.5rem] min-w-0 flex-1 flex-col gap-1.5 @max-[46rem]/now:aspect-video @max-[46rem]/now:flex-auto @min-[26rem]/now:min-h-[12.5rem]">
      {picture && scene ? (
        <SceneCanvas
          monitor={{
            frame,
            disabled,
            viewOnlyHint: map.foreign
              ? "Editing live in Scenes · the map here is view-only."
              : undefined,
            frameOnly: stale || screen?.liveEligibility === "poster",
          }}
          scene={scene}
          sources={sources}
          navigation={map.navigation}
          selected={item?.id}
          interacting
          select={map.select}
          update={(next, continuing) => {
            if (!disabled) void map.change(next, continuing);
          }}
          onMoving={map.setMoving}
        />
      ) : (
        <div className="relative min-h-40 flex-1 overflow-hidden rounded-sm bg-[#101218]">
          {frame}
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-2 top-2 z-10 mx-auto w-fit max-w-[calc(100%-1rem)] rounded bg-ink-950/95 px-2 py-1 text-xs text-ink-200 empty:hidden">
        {stale && (
          <p role="status" className="text-amber-200">
            Preview out of date · showing the last confirmed picture
          </p>
        )}
        {fallback && (
          <p>
            {thumbnail
              ? "Saved preview · live picture unavailable"
              : "Live picture unavailable"}
          </p>
        )}
        {map.problem && (
          <p role="alert" className="text-xs text-amber-200">
            {map.problem}
          </p>
        )}
      </div>
    </div>
  );
}
