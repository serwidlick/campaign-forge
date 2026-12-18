import { useContext, useEffect, useState } from "react";
import { useStore } from "zustand";
import { SceneMapControls } from "@/features/scenes/SceneMapControls";
import { SceneScreens } from "@/features/scenes/screen-context";
import type { WatchReply } from "@/lib/screen-watch";
import type { ScreenStatus, ScreenSummary } from "@/lib/types";
import { MapSurface } from "./MapSurface";
import {
  PlayerDisplay,
  type DisplayBounds,
  type DisplayPlane,
  type DisplayStatus,
} from "./PlayerDisplay";
import { screenNames } from "./now-playing-screens";
import { displayLabel, liveRestriction } from "./screen-status";
import { useLiveMap } from "./use-live-map";
import { useLivePicture, useScreenOutput } from "./use-live-picture";
import { useMonitorTools } from "./use-monitor-tools";
import type { Controller } from "./use-playback";

interface Paint {
  state: DisplayStatus;
  bounds?: DisplayBounds;
  plane: DisplayPlane;
  frame?: string;
  revision?: number;
}

// A normal round trip should never flash a notice over the GM's gesture.
// Restart the grace period on real progress, not on every pointer sample.
function useSlowCamera(revision: number | undefined) {
  const [slow, setSlow] = useState<number>();
  useEffect(() => {
    if (revision === undefined) return;
    const timeout = window.setTimeout(() => setSlow(revision), 1200);
    return () => window.clearTimeout(timeout);
  }, [revision]);
  return revision !== undefined && slow === revision;
}

function monitorNotice(
  screen: ScreenSummary,
  reply: WatchReply | undefined,
  paint: DisplayStatus | undefined,
  unavailable: boolean,
  stale: boolean,
) {
  if (unavailable) return "Live picture unavailable";
  if (["clearing", "expired", "offline", "background"].includes(screen.display))
    return displayLabel(screen);
  const name = "Screen " + screen.target;
  if (!reply) return "Connecting to " + name + "…";
  if (reply.expired) return "Display expired";
  if (reply.background) return "Screen in background";
  if (stale || reply.refreshing) return "Refreshing picture…";
  if (reply.failed) return name + " could not confirm the Show.";
  if (reply.pending) return "Preparing the next Show…";
  if (!reply.confirmed) return "Waiting for " + name + " to confirm…";
  if (reply.output.state === "blank") return "Blank";
  const video = reply.output.playback?.current || reply.output.poster;
  if (paint === "unavailable" || reply.interrupted)
    return video
      ? "Live video unavailable · still frame"
      : "Live picture unavailable";
  if (paint === "loading" && video) return "Loading video…";
}

/** A silent monitor of one physical display. Only an edit owned by this
 * monitor may move a public map ahead of the received picture. */
export function ScenePreview({
  controller,
  screen,
  status,
  targets,
}: {
  controller: Controller;
  status: ScreenStatus;
  screen: ScreenSummary;
  targets?: number[];
}) {
  const uncertain = useStore(controller.state, (s) => s.uncertain);
  const updating = useStore(controller.state, (s) => s.busy === "updateLive");
  const offline = !!useContext(SceneScreens)?.offline || uncertain;
  const [paint, setPaint] = useState<Paint>();
  const { reply, read, now, disconnected, stale } = useScreenOutput(
    status.epoch,
    screen,
    !offline,
  );
  const { layout, failed } = useLivePicture(
    controller,
    screen,
    updating ? undefined : reply,
    offline,
  );
  const output = reply?.expired ? undefined : reply?.output;
  const prepared =
    !!output?.frame &&
    paint?.frame === output.frame &&
    paint.revision === output.revision &&
    paint.state === "ready";
  const sameShow =
    !offline &&
    !screen.pendingPlayback &&
    !!screen.presentationId &&
    !!reply &&
    !!output?.frame &&
    reply.presentationId === screen.presentationId &&
    !reply.pending &&
    !reply.interrupted &&
    !reply.refreshing &&
    !reply.expired;
  const confirmed =
    prepared &&
    sameShow &&
    !output?.poster &&
    screen.display === "showing" &&
    screen.revision === output?.revision &&
    !!reply?.confirmed;

  // Map movement retains its existing presentation audience. Selecting a
  // different TV to inspect never changes the command destination.
  const selected = targets?.includes(screen.target) ? targets : undefined;
  const recipients = status.screens?.filter((s) =>
    selected?.includes(s.target),
  );
  const map = useLiveMap({
    controller,
    targets: selected,
    base: layout?.scene,
    offline,
    scope: JSON.stringify(
      recipients?.map((s) => [
        s.target,
        s.pairingRevision,
        s.presentationId,
        s.dimensions,
      ]),
    ),
  });
  // Only one live request can be in flight. A watch beyond that revision
  // belongs to a different change, even if the Show itself hasn't changed.
  const ownCamera =
    map.cameraOnly &&
    sameShow &&
    !!selected &&
    screen.sceneId === map.scene?.id &&
    reply.sceneId === screen.sceneId &&
    !screen.failed &&
    !reply.failed &&
    !reply.background &&
    !output.poster &&
    !failed &&
    paint?.state !== "unavailable" &&
    (output.revision <= screen.revision ||
      (updating &&
        (output.cameraOnly ?? output.keepVisuals) === true &&
        output.revision === screen.revision + 1));
  const previewing =
    ownCamera && (map.pendingCamera || map.moving || updating || !confirmed);
  const slow = useSlowCamera(
    previewing && !confirmed ? screen.revision : undefined,
  );
  // The watch can run ahead of our map receipt or lag behind it. A video
  // loop can also briefly buffer on an otherwise confirmed picture.
  const painting =
    sameShow &&
    !!output &&
    !output.poster &&
    // Two map moves in a row can replace a frame before it is read. That
    // frame is then unavailable, but the screen has already moved on and
    // the next watch brings its picture. Only the current one is a failure.
    (paint?.state !== "unavailable" ||
      (paint.revision ?? Infinity) < screen.revision) &&
    ((map.active && (updating || output.revision <= screen.revision)) ||
      (output.revision === screen.revision &&
        !!reply?.confirmed &&
        !!output.playback?.current &&
        paint?.state === "loading"));
  const tools = useMonitorTools(
    controller,
    screen,
    confirmed && !previewing,
    painting,
    previewing,
  );
  // Our camera receipt can beat the monitor stream. Leave the current
  // countdown visible until its next frame arrives, with inputs disabled.
  const hideStale =
    stale && !previewing && !(map.active && tools.retainingTimer);
  const restriction =
    selected &&
    liveRestriction({
      ...status,
      target: selected.length > 1 ? 0 : selected[0]!,
    });
  const mapHint = map.foreign
    ? "Editing live in Scenes · the map here is view-only."
    : !selected
      ? "Choose the playing scene for this screen to move its map."
      : restriction;
  // The live grant already covers this camera. Consecutive drags and wheel
  // turns can share it while the monitor fetches the matching raster.
  const disabled =
    !!mapHint || tools.active || (!ownCamera && (!confirmed || !layout));
  const update = (next: Parameters<typeof map.change>[0], more?: boolean) => {
    if (!disabled) void map.change(next, more);
  };
  const { scene, item } = map;
  const hasMap = scene?.items.some(
    (i) => i.kind === "map" && !i.hidden && !i.locked,
  );
  const notice =
    previewing && !slow
      ? undefined
      : (monitorNotice(
          screen,
          reply,
          paint?.state,
          offline || disconnected,
          stale,
        ) ?? (failed ? "Map controls unavailable" : undefined));
  const destinations = selected && screenNames(selected);
  return (
    // A narrow monitor needs 9rem for the picture, 2rem for map controls,
    // two tool rows (70px) and two gaps (12px), even with a 16:9 aspect.
    <div className="relative flex min-h-[16.125rem] min-w-0 flex-1 flex-col gap-1.5 @max-[60rem]/now:aspect-video @max-[60rem]/now:flex-auto">
      <div
        className="relative min-h-36 flex-1 overflow-hidden rounded-sm bg-black"
        data-screen-monitor={screen.target}
        data-revision={output?.revision}
        data-paint={previewing && !prepared ? "loading" : paint?.state}
      >
        {/* Keep the decoder through a redraw but hide a superseded frame. */}
        <div className={hideStale ? "invisible" : undefined}>
          <PlayerDisplay
            output={output}
            camera={
              previewing
                ? { revision: screen.revision, updating, moving: map.moving }
                : undefined
            }
            dimensions={reply?.dimensions ?? screen.dimensions ?? [1920, 1080]}
            title={"Preview of Screen " + screen.target}
            read={read}
            now={now}
            onStatus={(state, bounds, current, plane) =>
              setPaint({
                state,
                bounds,
                plane,
                frame: current?.frame,
                revision: current?.revision,
              })
            }
            feedback={tools.feedback}
          />
        </div>
        {paint?.bounds && output?.frame && (
          <div
            data-playing-canvas
            className="absolute overflow-hidden"
            style={paint.bounds}
          >
            {scene && hasMap && (
              <MapSurface
                scene={scene}
                plane={paint.plane}
                previewing={previewing}
                moving={map.moving}
                navigation={map.navigation}
                sources={map.sources}
                selected={item?.id}
                select={map.select}
                update={update}
                onMoving={map.setMoving}
                disabled={disabled}
              />
            )}
            {tools.surface}
          </div>
        )}
        {(notice || map.problem) && (
          <div className="pointer-events-none absolute inset-x-2 top-2 z-20 mx-auto w-fit max-w-[calc(100%-1rem)] rounded bg-ink-950/95 px-2 py-1 text-xs text-ink-200">
            {notice && <p role="status">{notice}</p>}
            {map.problem && (
              <p role="alert" className="text-amber-200">
                {map.problem}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="@container flex min-h-8 min-w-0 shrink-0 items-center gap-2 text-[11px] text-ink-400">
        {hasMap ? (
          mapHint ? (
            <span role="status">{mapHint}</span>
          ) : item && !disabled ? (
            <>
              <span
                className="max-w-[38%] shrink-0 truncate"
                title={"Map on " + destinations}
              >
                Map ·{" "}
                {selected && selected.length > 2
                  ? selected.length + " screens"
                  : destinations}
              </span>
              <SceneMapControls
                item={item}
                live
                update={update}
                navigation={map.navigation}
              />
            </>
          ) : tools.active ? (
            "Stop the tool to move the map."
          ) : (
            "Select a map to explore."
          )
        ) : (
          <span>
            Screen {screen.target} · {displayLabel(screen)}
          </span>
        )}
      </div>
      {tools.toolbar}
    </div>
  );
}
