import { useContext, useLayoutEffect, useRef, useState } from "react";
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
import type { useLiveMap } from "./use-live-map";
import { useScreenOutput } from "./use-live-picture";
import { useMonitorTools } from "./use-monitor-tools";
import type { Controller } from "./use-playback";

interface Paint {
  state: DisplayStatus;
  bounds?: DisplayBounds;
  plane: DisplayPlane;
  frame?: string;
  revision?: number;
}

// Per-screen delivery is reported in Screens. The monitor only overlays
// failures or durable display states, never the normal trip to a TV.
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
  if (!reply) return;
  if (reply.expired) return "Display expired";
  if (reply.background) return "Screen in background";
  if (reply.failed) return name + " could not confirm the Show.";
  if (stale || reply.refreshing || reply.pending || !reply.confirmed) return;
  if (reply.output.state === "blank") return "Blank";
  const video = reply.output.playback?.current || reply.output.poster;
  if (paint === "unavailable" || reply.interrupted)
    return video
      ? "Live video unavailable · still frame"
      : "Live picture unavailable";
}

/** A silent monitor of one physical display. Only an edit owned by this
 * monitor may move a public map ahead of the received picture. */
export function ScenePreview({
  controller,
  screen,
  status,
  targets,
  map,
  failed,
  blocked,
}: {
  controller: Controller;
  status: ScreenStatus;
  screen: ScreenSummary;
  targets?: number[];
  map: ReturnType<typeof useLiveMap>;
  failed: boolean;
  blocked: boolean;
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
  const layout = map.confirmed;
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
    stale && !previewing && !(map.active && (sameShow || tools.retainingTimer));
  const restriction =
    selected &&
    liveRestriction({
      ...status,
      target: selected.length > 1 ? 0 : selected[0]!,
    });
  const mapHint = map.foreign
    ? "Wait for the current screen operation to finish."
    : !selected
      ? "Choose the playing scene for this screen to move its map."
      : restriction;
  // The live grant already covers this camera. Consecutive drags and wheel
  // turns can share it while the monitor fetches the matching raster.
  const disabled =
    !!mapHint ||
    blocked ||
    map.applying ||
    tools.active ||
    (!ownCamera && (!confirmed || !layout || layout.id !== screen.sceneId));
  const update = (next: Parameters<typeof map.change>[0], more?: boolean) => {
    if (!disabled) void map.change(next, more);
  };
  const { scene, item } = map;
  const hasMap = scene?.items.some(
    (i) => (i.kind === "map" || i.kind === "battle") && !i.hidden && !i.locked,
  );
  const notice = previewing
    ? undefined
    : (monitorNotice(
        screen,
        reply,
        paint?.state,
        offline || disconnected,
        stale,
      ) ?? (failed ? "Map controls unavailable" : undefined));
  const mapTools = useRef<HTMLDivElement>(null);
  const mapLink = useRef<{ source?: string | null; back: boolean }>(undefined);
  // The host checks a linked map before replacing the toolbar. Restore focus
  // only when that replacement removed it, never after the GM moved elsewhere.
  useLayoutEffect(() => {
    const link = mapLink.current;
    const tools = mapTools.current;
    if (!link || !tools || !item || disabled || item.sourceId === link.source)
      return;
    const button = tools.querySelector<HTMLButtonElement>(
      link.back ? '[aria-haspopup="menu"]' : '[data-map-link="back"]',
    );
    if (!button) return;
    mapLink.current = undefined;
    if (
      document.activeElement === document.body ||
      tools.contains(document.activeElement)
    )
      button.focus({ preventScroll: true });
  }, [item, disabled, map.navigation.marks, map.navigation.parent]);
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
            title={"Live view of Screen " + screen.target}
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
            {selected && scene && hasMap && (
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
        {(notice || (selected && map.problem)) && (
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
      <div
        ref={mapTools}
        onClickCapture={(event) => {
          const action = (event.target as Element).closest<HTMLElement>(
            "[data-map-link]",
          )?.dataset.mapLink;
          mapLink.current = action
            ? { source: item?.sourceId, back: action === "back" }
            : undefined;
        }}
        className="@container flex min-h-8 min-w-0 shrink-0 items-center gap-2 text-[11px] text-ink-400"
      >
        {hasMap ? (
          mapHint ? (
            <span role="status">{mapHint}</span>
          ) : item && !disabled ? (
            <>
              <span
                className="max-w-[38%] shrink-0 truncate @max-[26rem]:sr-only"
                title={"Map on " + destinations}
              >
                Map ·{" "}
                {selected && selected.length > 2
                  ? selected.length + " screens"
                  : destinations}
              </span>
              <span className="shrink-0 @min-[26rem]:hidden" aria-hidden>
                {selected &&
                  (selected.length > 2
                    ? selected.length + " TVs"
                    : "TV " + selected.join(", "))}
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
