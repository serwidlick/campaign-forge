import { ClockLoss } from "@/features/table/SaveLiveScene";
import { switchLoss } from "@/features/table/now-playing-screens";
import { Play, Settings2 } from "lucide-react";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/Button";
import { displayLabel } from "@/features/table/screen-controller";
import {
  sameDisplays,
  sameRevision,
  screenAudience,
  samePaint,
  type ScreenReceipt,
} from "@/features/table/screen-status";
import { errorMessage } from "@/lib/tauri";
import type { PagedScreenSource, PlaybackRouting } from "@/lib/types";

import {
  hasSceneMedia,
  hasSceneOutput,
  visibleVideos,
  type Library,
  type Scene,
} from "./model";
import { MediaDestinations, RoutingSummary } from "./MediaDestinations";
import {
  auditionScene,
  defaultRoute,
  singleScreenRoute,
} from "./playback-routing";
import { Audition } from "./MediaPreview";
import { usePreviewReady } from "./presentation/use-preview-ready";
import { PreviewFrames } from "./presentation/PreviewFrames";
import { PreviewPages } from "./presentation/PreviewPages";
import {
  DestinationControls,
  PreviewControl,
} from "./presentation/DestinationControls";
import { useScreenReceipts, type LiveDraft } from "./use-screen-receipts";
import type { CheckState } from "./scene-checks";
import { useScenePreview } from "./use-scene-preview";
import { destinationKey, displayRows, type DisplayRow } from "./display-status";
import type { CuePreview } from "./use-scene-queue";
import { recordShownCue } from "@/stores/scene-queue-store";
import type { QueueEntry } from "./cue-list";
import { SceneAlert } from "./SceneAlert";
import { SceneDialog } from "./SceneDialog";
import { LiveCopies } from "./LiveCopies";
import { SceneScreens } from "./screen-context";

const changedPicture =
  "The live picture changed. Reopen its live copy or save this version as a new scene before replacing it.";

type Props = LiveDraft & {
  cue?: QueueEntry;
  cuePreview?: CuePreview;
  clearCuePreview: () => void;
  scene: Scene;
  pageSource?: PagedScreenSource;
  pageReason?: string;
  checks?: CheckState;
  blocked?: boolean;
  library: Library;
  saved: boolean;
  onStatus: (rows: DisplayRow[]) => void;
  prepareCopy: () => Promise<
    ((scene: Scene, receipt: ScreenReceipt) => boolean) | undefined
  >;
  onMissingCopy: () => void;
  onCopySaved: () => void;
};
type Connection = NonNullable<React.ContextType<typeof SceneScreens>>;

export function SceneOutput(props: Props) {
  const connection = useContext(SceneScreens);
  return connection ? <Output {...props} connection={connection} /> : null;
}

function Output({
  cue,
  cuePreview,
  clearCuePreview,
  scene,
  pageSource,
  pageReason,
  checks,
  blocked,
  library,
  saved,
  liveOnly,
  liveBase,
  prepareCopy,
  onConfirmed,
  onLost,
  onMissingCopy,
  onCopySaved,
  onStatus,
  connection,
}: Props & { connection: Connection }) {
  const { controller, hosting, offline, connect } = connection;
  const {
    state,
    screens,
    targets,
    protection,
    updating,
    stale,
    presented,
    opened,
  } = useScreenReceipts(controller, scene, {
    liveOnly,
    liveBase,
    onConfirmed,
    onLost,
  });
  const {
    status,
    busy,
    uncertain,
    error,
    checkPreviousScreen,
    previousTargets,
  } = state;
  const [opening, setOpening] = useState(false);
  const [routingFor, setRoutingFor] = useState<{
    scene: Scene;
    audience: string;
    initial: PlaybackRouting;
    previewProof?: string;
  }>();
  const [lastRoute, setLastRoute] = useState<{
    audience: string;
    videoIds: string[];
    route: PlaybackRouting;
  }>();
  const audience = destinationKey(status);
  const [fade, setFade] = useState(false);
  const [liveError, setLiveError] = useState("");
  const [dismissedWarning, setDismissedWarning] = useState<string>();
  const actionTrigger = useRef<HTMLButtonElement | null>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const { request, dismiss, frame, approved, pages, preparing, problem, loss } =
    useScenePreview(controller, scene, library, pageSource, offline);
  const paint = usePreviewReady(approved, targets);
  const ready = !!pages || paint.ready;
  const changes =
    approved && status && switchLoss(status, status.target)?.key !== loss;
  const label =
    status?.target === 0 ? "all screens" : "Screen " + status?.target;
  const disabled =
    !!blocked || !!offline || !!busy || uncertain || opening || !!preparing;
  const sending = busy === "updateLive";
  const connected = !!status && hosting && targets.length > 0;
  const canSend = connected && targets.every((s) => s.dimensions);
  const invalidPicture = !!checks?.issues.length || !!checks?.problem;
  const previewDisabled =
    disabled ||
    invalidPicture ||
    !hasSceneOutput(scene) ||
    targets.some((s) => s.pendingPlayback);
  if (
    routingFor &&
    (!canSend ||
      uncertain ||
      offline ||
      (routingFor.previewProof &&
        routingFor.previewProof !== approved?.proof) ||
      routingFor.audience !== audience ||
      routingFor.scene !== scene)
  )
    setRoutingFor(undefined);
  const media = hasSceneMedia(scene);
  const routing = approved?.source.scene ? approved.source.routing : undefined;
  const audition = useMemo(
    () => auditionScene(scene, routing),
    [scene, routing],
  );
  const failure = problem || liveError || error;
  const retrying = uncertain && !offline && !failure;
  // A slow request can blur its disabled button before showModal runs.
  useLayoutEffect(() => {
    if (frame || disabled || !actionTrigger.current) return;
    if (document.activeElement === document.body)
      actionTrigger.current.focus({
        preventScroll: true,
      });
    actionTrigger.current = null;
  }, [frame, disabled, failure]);

  useEffect(() => {
    onStatus(displayRows(status, uncertain, sending));
  }, [onStatus, status, uncertain, sending]);

  function review(trigger: HTMLButtonElement, asPages = false) {
    if (asPages && (!pageSource || !connected)) return;
    actionTrigger.current = trigger;
    setFade(false);
    setLiveError("");
    if (!asPages && canSend && media) {
      const previous =
        lastRoute?.audience === audience
          ? {
              ...lastRoute.route,
              poster:
                lastRoute.route.poster &&
                visibleVideos(scene).some((v) =>
                  lastRoute.videoIds.includes(v.id),
                ),
            }
          : undefined;
      const direct =
        single && singleScreenRoute(scene, single, previous, library);
      if (direct) void request(status, false, direct);
      else
        setRoutingFor({
          scene,
          audience,
          initial: previous ?? defaultRoute(),
        });
      return;
    }
    void request(connected && (asPages || canSend) ? status : null, asPages);
  }

  const first = targets[0];
  const canRead =
    first &&
    targets.every(
      (t) =>
        t.display === "showing" &&
        t.sceneId != null &&
        t.sceneId === first.sceneId &&
        !t.pendingPlayback &&
        (targets.length === 1 ||
          (!!first.presentationId &&
            first.presentationId === t.presentationId &&
            first.variant === t.variant)),
    );
  async function recover(trigger: HTMLButtonElement) {
    if (!status || !first || !canRead || disabled) return;
    actionTrigger.current = trigger;
    dismiss();
    setLiveError("");
    setOpening(true);
    try {
      const open = await prepareCopy();
      if (!open) return;
      const copy = await controller.live(status, first);
      // The outgoing draft may have lost its last spare while the host
      // read the other TV. A successful Save already protects that draft.
      if (protection && !(await controller.recoverable(protection))) {
        onMissingCopy();
        return;
      }
      const current = controller.state.getState();
      const latest = current.status;
      if (
        !latest ||
        current.busy ||
        current.uncertain ||
        !sameRevision(status, latest) ||
        !sameDisplays(status, latest) ||
        !screenAudience(latest).targets.every(
          (t) =>
            t.display === "showing" &&
            !t.pendingPlayback &&
            targets.some(
              (before) =>
                samePaint(before, t) &&
                before.presentationId === t.presentationId &&
                before.variant === t.variant,
            ),
        ) ||
        copy.id !== first.sceneId
      )
        throw new Error(
          "The picture changed. Check the destination and open the TV copy again.",
        );
      if (open(copy, { epoch: status.epoch, targets })) opened(copy);
    } catch (err) {
      setLiveError(errorMessage(err));
    } finally {
      setOpening(false);
    }
  }

  async function show() {
    if (
      !status ||
      !approved ||
      !ready ||
      !(pages ? connected : canSend) ||
      (!pages && invalidPicture) ||
      disabled ||
      stale ||
      changes ||
      controller.state.getState().preview !== approved
    )
      return;
    const next = await controller.run(status, {
      action: "show",
      fade: fade && !pages && targets.every((t) => t.fades),
    });
    if (next && routing)
      setLastRoute({
        audience,
        route: routing,
        videoIds: visibleVideos(scene).map((v) => v.id),
      });
    if (next && !pages && cue?.cue.sceneId === scene.id && !cue.missing)
      recordShownCue(
        cue,
        targets.map((t) => t.target),
        next,
      );
    presented(next, !!pages);
  }

  const single = status?.target ? targets[0] : undefined;
  // A cue may have waited for a save or library refresh. Only open the
  // ordinary private preview for that exact draft and original destination.
  const previewStagedCue = useEffectEvent((cue: CuePreview) => {
    if (cue !== cuePreview) return;
    clearCuePreview();
    if (
      cue.scene !== scene ||
      !previewButton.current ||
      document.querySelector("dialog[open]")
    )
      return;
    if (cue.destination !== audience || previewDisabled) {
      setLiveError(
        !hasSceneOutput(scene)
          ? "This cue has no visible layers or audio to preview."
          : "Cue opened privately. Check the selected screens and choose Preview when ready.",
      );
      return;
    }
    review(previewButton.current);
  });
  useEffect(() => {
    if (!cuePreview) return;
    // Let the unsaved-draft dialog release focus and the new cue paint
    // before opening another modal. Leaving the queue cancels this handoff.
    const id = requestAnimationFrame(() => previewStagedCue(cuePreview));
    return () => cancelAnimationFrame(id);
  }, [cuePreview]);
  // Dismiss only this notification. Preview and Show still guard the live copy.
  const warningKey =
    stale && status
      ? `${status.epoch}:${status.target}:${status.revision}`
      : undefined;
  const warn = warningKey && warningKey !== dismissedWarning;
  return (
    <section
      aria-label="On screen"
      onBlur={({ target, relatedTarget }) => {
        // A status retry can temporarily disable the focused control.
        if (
          !relatedTarget &&
          target instanceof HTMLButtonElement &&
          target.disabled
        )
          actionTrigger.current ??= target;
      }}
      className="relative flex max-h-[45%] min-h-0 shrink-0 flex-col border-t border-ink-800 bg-ink-950 text-xs text-ink-200"
    >
      <div className="overflow-auto px-4 @max-[28rem]:px-2">
        {/* Reserve the same destination and action rows through pairing,
          selection and retries so the canvas above keeps its dimensions.
          Blank lives in the safety group at the top, in every mode. */}
        <div className="grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-1 @min-[56rem]:grid-cols-[minmax(0,1fr)_auto]">
          <DestinationControls
            connection={connection}
            status={status}
            disabled={disabled}
          />
          <div className="flex min-h-[42px] min-w-0 items-center justify-end gap-2 @max-[26rem]:gap-x-1 @max-[20rem]:flex-wrap @min-[56rem]:min-h-[50px] @min-[56rem]:w-[19rem]">
            <div className="flex min-h-8.5 min-w-0 items-center justify-end gap-2 @max-[20rem]:basis-full">
              {retrying && (
                <span
                  role="status"
                  className="text-amber-200"
                  title="Cannot confirm the screens"
                >
                  <span className="sr-only">Cannot confirm the screens · </span>
                  Retrying…
                </span>
              )}
              {!uncertain && !connected && (
                <span className="text-ink-400">
                  {screens.length
                    ? "Select a screen to present."
                    : "Pair a TV to present."}
                </span>
              )}
              {!uncertain && connected && !canSend && (
                <span
                  className="text-amber-200"
                  title="Use one handout or a single text clue of up to 2,000 characters. Reconnect the selected screens to show pictures."
                >
                  Text only
                  <span className={pageSource ? "sr-only" : undefined}>
                    {" "}
                    · reconnect for pictures
                  </span>
                </span>
              )}
              {canSend && canRead && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 shrink-0 text-[13px]"
                  title={`Open “${first.title || "Untitled scene"}” from ${label} privately`}
                  disabled={disabled}
                  aria-busy={opening}
                  onClick={(event) => void recover(event.currentTarget)}
                >
                  Open TV copy
                </Button>
              )}
              {canSend &&
                !canRead &&
                targets.length > 1 &&
                targets.some(
                  (t) => t.display === "showing" && t.sceneId != null,
                ) && (
                  <span className="line-clamp-2 text-ink-300">
                    Select one TV to open its copy.
                  </span>
                )}
            </div>
            <PreviewControl
              ref={previewButton}
              destination={canSend ? label : undefined}
              busy={preparing === "preview"}
              disabled={previewDisabled}
              pages={
                pageSource && connected
                  ? { busy: preparing === "pages", disabled }
                  : undefined
              }
              pagesReason={
                pageReason ??
                (!connected ? "Connect a screen to preview pages." : undefined)
              }
              review={review}
            />
          </div>
        </div>
      </div>
      {!frame && (checkPreviousScreen || warn || failure) && (
        <div className="absolute right-3 bottom-full z-10 mb-2 flex max-h-[40dvh] max-w-[min(28rem,calc(100%-1.5rem))] flex-col items-end gap-2 overflow-auto overscroll-contain">
          {checkPreviousScreen && (
            <p
              role="alert"
              className="rounded-lg border border-amber-400/40 bg-ink-900 p-3 text-amber-200"
            >
              Check {previousTargets.map((t) => "Screen " + t).join(", ")}. The
              previous TV may still show the last frame.
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  controller.state.setState({ checkPreviousScreen: false })
                }
              >
                Dismiss
              </Button>
            </p>
          )}
          {warn && (
            <SceneAlert
              inline
              tone="warning"
              message={changedPicture}
              dismissLabel="Dismiss live copy warning"
              dismiss={() => setDismissedWarning(warningKey)}
            />
          )}
          {failure && (
            <SceneAlert
              inline
              message={failure}
              dismiss={() =>
                problem
                  ? dismiss()
                  : liveError
                    ? setLiveError("")
                    : controller.state.setState({ error: null })
              }
            />
          )}
        </div>
      )}
      {routingFor && canSend && (
        <MediaDestinations
          key={audience}
          initial={routingFor.initial}
          library={library}
          scene={scene}
          targets={targets}
          close={() => setRoutingFor(undefined)}
          rehearse={() => {
            setRoutingFor(undefined);
            void request(null, false);
          }}
          review={(route) => {
            setRoutingFor(undefined);
            void request(status, false, route);
          }}
        />
      )}
      {frame && (
        <SceneDialog
          wide
          title={approved ? "Private preview for " + label : "Private preview"}
          close={dismiss}
        >
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-[3_1_30rem] space-y-3">
              {pages ? (
                <PreviewPages pages={pages} targets={targets} />
              ) : frame.data ? (
                <PreviewFrames
                  report={paint.report}
                  scene={scene}
                  library={library}
                  data={frame.data}
                  fade={fade}
                  poster={routing?.poster}
                  targets={approved ? targets : undefined}
                />
              ) : (
                <p role="alert" className="text-amber-200">
                  Private preview unavailable. Go back and try again.
                </p>
              )}
            </div>
            <div className="min-w-0 flex-[1_1_14rem] space-y-3">
              <h3 className="break-words font-medium text-ink-100">
                {pages
                  ? pages.source.message
                    ? "Paged text"
                    : "Paged handout"
                  : scene.name || "Untitled scene"}
              </h3>
              {routing && approved && (
                <div className="space-y-2">
                  <RoutingSummary
                    scene={scene}
                    targets={targets}
                    route={routing}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="border border-ink-700"
                    aria-haspopup="dialog"
                    disabled={disabled}
                    onClick={() =>
                      setRoutingFor({
                        scene,
                        audience,
                        initial: routing,
                        previewProof: approved.proof,
                      })
                    }
                  >
                    <Settings2 size={14} /> Playback settings
                  </Button>
                </div>
              )}
              {media && !pages && (
                <Audition scene={audition} library={library} />
              )}
              {approved ? (
                <>
                  {targets.some((s) => s.presentationId) && (
                    <p className="text-xs text-amber-200">
                      Showing this scene starts a new presentation. Playback,
                      cues and countdowns reset.
                    </p>
                  )}
                  <p className="text-xs text-ink-300">Currently on screen</p>
                  {targets.map((s) => (
                    <div
                      key={s.target}
                      className="flex items-center gap-2 rounded-lg bg-ink-950 p-2"
                    >
                      {approved.current?.[s.target] &&
                        s.display === "showing" && (
                          <img
                            className="h-14 w-20 bg-black object-contain"
                            src={
                              "data:image/png;base64," +
                              approved.current[s.target]
                            }
                            alt={"Confirmed picture on Screen " + s.target}
                          />
                        )}
                      <span className="min-w-0 text-xs">
                        <b>Screen {s.target}</b>
                        <span className="mt-1 block break-words text-ink-300">
                          {(s.display === "showing" && s.title) ||
                            displayLabel(s)}
                        </span>
                      </span>
                    </div>
                  ))}
                  {!saved && !pages && (
                    <p className="text-xs text-amber-200">
                      Unsaved changes stay live only.
                    </p>
                  )}
                </>
              ) : (
                <p>
                  {canSend
                    ? "Private rehearsal. Close this preview and review playback destinations before presenting."
                    : "Connect and select a screen to present."}
                </p>
              )}
              {frame.wholeBody && (
                <p className="text-amber-200">
                  A handout has no Players know heading. Its whole body is
                  visible.
                </p>
              )}
              {approved &&
                !pages &&
                !media &&
                (targets.every((t) => t.fades) ? (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={fade}
                      onChange={(e) => setFade(e.target.checked)}
                      className="accent-ember-400"
                    />
                    Fade in from black · 180 ms
                  </label>
                ) : (
                  <p className="text-xs text-ink-300">
                    Immediate cut · a screen uses reduced motion or does not
                    support fades.
                  </p>
                ))}
              {approved && (
                <ClockLoss screens={targets} controller={controller} />
              )}
              {approved && status && (
                <LiveCopies
                  key={approved.proof}
                  status={status}
                  controller={controller}
                  disabled={disabled}
                  onSaved={() => {
                    // Newly written copies require a fresh review. Keep the draft private.
                    dismiss();
                    onCopySaved();
                  }}
                />
              )}
              {changes && (
                <p role="alert" className="text-amber-200">
                  The clocks or available copies changed. Preview again before
                  showing.
                </p>
              )}
              {stale && (
                <p role="alert" className="text-amber-200">
                  {changedPicture}
                </p>
              )}
              {error && (
                <p role="alert" className="text-red-300">
                  {error}
                </p>
              )}
            </div>
          </div>
          <footer className="sticky -bottom-5 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 bg-ink-900 px-5 py-3">
            <span className="flex-1" />
            <Button variant="ghost" onClick={dismiss}>
              Back to scene
            </Button>
            {approved ? (
              <Button
                disabled={
                  !ready ||
                  disabled ||
                  !!changes ||
                  !!stale ||
                  (!pages && invalidPicture)
                }
                onClick={() => void show()}
              >
                <Play size={15} />
                {!pages && updating ? "Update" : "Show"} on {label}
              </Button>
            ) : (
              !screens.length && (
                <Button
                  disabled={disabled}
                  onClick={() => {
                    dismiss();
                    connect();
                  }}
                >
                  Connect a screen
                </Button>
              )
            )}
          </footer>
        </SceneDialog>
      )}
    </section>
  );
}
