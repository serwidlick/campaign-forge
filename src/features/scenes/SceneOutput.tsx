import {
  LoaderCircle,
  Monitor,
  MonitorOff,
  MousePointer2,
  Play,
  Radio,
  ScanEye,
  Settings2,
  Square,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/Button";
import {
  displayLabel,
  liveRestriction,
  LostLiveCopy,
  type PrepareLive,
} from "@/features/table/screen-controller";
import { errorMessage } from "@/lib/tauri";
import type { PagedScreenSource, PlaybackRouting } from "@/lib/types";

import {
  hasSceneOutput,
  visibleVideos,
  type Library,
  type Scene,
} from "./model";
import { MediaDestinations, RoutingSummary } from "./MediaDestinations";
import { singleScreenRoute } from "./playback-routing";
import { Audition, MediaPreview } from "./MediaPreview";
import { LiveTools } from "./LiveTools";
import { useScreenReceipts, type LiveDraft } from "./use-screen-receipts";
import { useLiveFrames } from "./use-live-frames";
import { useScenePreview } from "./use-scene-preview";
import { destinationKey, displayRows, type DisplayRow } from "./display-status";
import type { CuePreview } from "./use-run-session";
import { SceneAlert } from "./SceneAlert";
import { SceneDialog } from "./SceneDialog";
import { LiveCopies } from "./LiveCopies";
import { ScreenTargets } from "@/features/table/ScreenTargets";
import { SceneScreens } from "./screen-context";

const changedPicture =
  "The live picture changed. Reopen its live copy or save this version as a new scene before replacing it.";

type Props = LiveDraft & {
  cuePreview?: CuePreview;
  clearCuePreview: () => void;
  moving: boolean;
  scene: Scene;
  pageSource?: PagedScreenSource;
  compact?: boolean;
  blocked?: boolean;
  library: Library;
  saved: boolean;
  onStatus: (rows: DisplayRow[]) => void;
  onEditLive: PrepareLive;
  onMissingCopy: () => void;
  onSaveCopy: (scene: Scene) => Promise<boolean>;
};
type Connection = NonNullable<React.ContextType<typeof SceneScreens>>;

export function SceneOutput(props: Props) {
  const connection = useContext(SceneScreens);
  return connection ? <Output {...props} {...connection} /> : null;
}

function Output({
  cuePreview,
  clearCuePreview,
  moving,
  scene,
  pageSource,
  compact,
  blocked,
  library,
  saved,
  liveOnly,
  liveBase,
  liveOrigin,
  onEditLive,
  onConfirmed,
  onLost,
  onMissingCopy,
  onSaveCopy,
  onStatus,
  controller,
  hosting,
  offline,
  connect,
}: Props & Connection) {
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
    liveOrigin,
    onConfirmed,
    onLost,
  });
  const {
    status,
    liveEdit,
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
  const liveStatus = useRef<HTMLDivElement>(null);
  const { request, dismiss, frame, approved, pages, preparing, problem } =
    useScenePreview(controller, scene, library, pageSource, offline);
  const label =
    status?.target === 0 ? "all screens" : "Screen " + status?.target;
  const disabled =
    !!blocked || !!offline || !!busy || uncertain || opening || !!preparing;
  const connected = !!status && hosting && targets.length > 0;
  const canSend = connected && targets.every((s) => s.dimensions);
  const previewDisabled =
    disabled ||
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
  const media = !!scene.tracks?.some((t) => !t.video?.hidden);
  const routing = approved?.source.scene ? approved.source.routing : undefined;
  const aspect = scene.canvas[0] / scene.canvas[1];
  const failure = problem || liveError || error;
  const sizes = approved
    ? Array.from(
        new Set(targets.map((s) => s.dimensions?.join("/") ?? "")),
      ).filter(Boolean)
    : [];

  // A slow request can blur its disabled button before showModal runs.
  // Live replaces Edit live, so focus the new status when it succeeds.
  useLayoutEffect(() => {
    if (frame || disabled || !actionTrigger.current) return;
    if (document.activeElement === document.body)
      (liveStatus.current ?? actionTrigger.current).focus({
        preventScroll: true,
      });
    actionTrigger.current = null;
  }, [frame, disabled, failure, liveEdit?.origin]);

  useEffect(() => {
    onStatus(displayRows(status, uncertain, busy === "updateLive"));
  }, [onStatus, status, uncertain, busy]);

  useLiveFrames(
    controller,
    liveOrigin && liveEdit?.origin === liveOrigin ? liveOrigin : undefined,
    scene,
    moving,
  );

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
          initial: previous ?? {
            poster: false,
            audioTarget: 0,
            tracks: {},
          },
        });
      return;
    }
    void request(connected && (asPages || canSend) ? status : null, asPages);
  }

  async function edit(trigger: HTMLButtonElement) {
    if (!status) return;
    actionTrigger.current = trigger;
    dismiss();
    setLiveError("");
    setOpening(true);
    try {
      const copy = await controller.startLive(status, onEditLive, protection);
      if (copy) opened(copy);
    } catch (err) {
      if (err instanceof LostLiveCopy) onMissingCopy();
      else setLiveError(errorMessage(err));
    } finally {
      setOpening(false);
    }
  }

  async function show() {
    if (
      !status ||
      !approved ||
      !(pages ? connected : canSend) ||
      disabled ||
      stale ||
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
      liveEdit ||
      !previewButton.current ||
      document.querySelector("dialog[open]")
    )
      return;
    if (cue.destination !== audience || previewDisabled) {
      setLiveError(
        !hasSceneOutput(scene)
          ? "This cue has no visible layers or audio to preview."
          : "Cue staged. Check the selected screens and choose Preview when ready.",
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
  const editable =
    canSend &&
    status.display === "showing" &&
    targets.every((s) => s.sceneId != null && s.display === "showing");
  const restricted = editable ? liveRestriction(status) : undefined;
  const blank = status && screens.length > 0 && (
    <>
      {single && (
        <Button
          size="sm"
          variant="ghost"
          className="@max-[25rem]:px-1"
          aria-label={"Blank Screen " + single.target}
          onClick={() => void controller.blank(status, single.target)}
        >
          <MonitorOff size={14} className="@max-[25rem]:hidden" /> Blank
        </Button>
      )}
      {(!single || screens.length > 1) && (
        <Button
          size="sm"
          variant="ghost"
          className="@max-[25rem]:px-1"
          onClick={() => void controller.blank(status, 0)}
        >
          <MonitorOff size={14} className="@max-[25rem]:hidden" /> Blank all
        </Button>
      )}
    </>
  );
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
      className="relative flex max-h-[45%] min-h-0 shrink-0 flex-col border-t border-ink-700 bg-ink-900 text-xs text-ink-200"
    >
      {compact && liveEdit && (
        <div className="flex flex-wrap items-center justify-between gap-1 p-1 @min-[56rem]:hidden">
          <span className="font-semibold text-red-200">
            Live · {label}
            {busy === "updateLive" ? " · Sending…" : ""}
          </span>
          {blank}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => controller.stopLive()}
          >
            Stop live
          </Button>
        </div>
      )}
      <div
        className={
          (compact && liveEdit ? "@max-[56rem]:hidden " : "") +
          "overflow-auto px-3"
        }
      >
        {/* Reserve the same destination and action rows through pairing,
          selection and retries so the canvas above keeps its dimensions. */}
        <div className="grid min-w-0 grid-cols-1 items-center gap-x-3 gap-y-1 py-1 @min-[56rem]:grid-cols-[minmax(0,1fr)_auto]">
          {liveEdit ? (
            <div
              ref={liveStatus}
              tabIndex={-1}
              role="status"
              className="flex min-h-14 min-w-0 flex-wrap content-center items-center gap-x-3 gap-y-1"
            >
              <span className="flex shrink-0 items-center gap-2 font-semibold text-red-200">
                <Radio size={16} /> Live on {label}
              </span>
              <span className="flex items-center gap-1.5 text-ink-200">
                <span
                  aria-hidden="true"
                  className={
                    "size-1.5 shrink-0 rounded-full " +
                    (busy === "updateLive" ? "bg-amber-300" : "bg-green-300")
                  }
                />
                {busy === "updateLive" ? (
                  "Sending changes…"
                ) : (
                  <span>
                    {status?.motionFrame ? "Moving" : "Confirmed"}
                    <span className="@min-[56rem]:@max-[65rem]:sr-only">
                      {status?.motionFrame
                        ? " · Full quality on release"
                        : " · Visible edits go straight to the screen."}
                    </span>
                  </span>
                )}
              </span>
            </div>
          ) : hosting && status && status.screens ? (
            <div className="grid min-h-14 min-w-0 items-center">
              <ScreenTargets
                compact
                controller={controller}
                connect={connect}
                disabled={disabled}
              />
            </div>
          ) : (
            <div className="flex min-h-14 min-w-0 items-center gap-3">
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0 border border-ink-700"
                onClick={connect}
                disabled={hosting && !status}
              >
                <Monitor size={15} />{" "}
                {hosting && !status ? "Checking screens…" : "Connect a screen"}
              </Button>
            </div>
          )}
          <div
            className={
              "flex min-h-8.5 min-w-0 flex-wrap content-center items-center justify-end gap-1 @max-[20rem]:gap-x-0 " +
              (liveEdit
                ? "@min-[48rem]:flex-nowrap"
                : pageSource
                  ? "@min-[56rem]:min-w-[36rem]"
                  : "@min-[56rem]:min-w-[27rem]")
            }
          >
            <div className="flex min-h-8.5 w-full items-center justify-end gap-1 @min-[48rem]:contents">
              {uncertain && (
                <span
                  role="alert"
                  className={
                    screens.length && !liveEdit ? "sr-only" : "text-amber-200"
                  }
                >
                  Cannot confirm the screen status. Retrying…
                </span>
              )}
              {!uncertain && !connected && (
                <span className="text-ink-400">
                  {screens.length
                    ? "Select a screen to present."
                    : "Prepare privately or pair a TV to present."}
                </span>
              )}
              {connected && !canSend && (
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
              {!liveEdit && pageSource && connected && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  aria-busy={preparing === "pages"}
                  onClick={(event) => review(event.currentTarget, true)}
                >
                  {preparing === "pages" ? (
                    <LoaderCircle
                      size={14}
                      className="motion-safe:animate-spin"
                    />
                  ) : (
                    <ScanEye size={14} />
                  )}
                  Preview as pages
                </Button>
              )}
              {!liveEdit && restricted && (
                <span className="max-w-64 text-amber-300">{restricted}</span>
              )}
              {!liveEdit && editable && !restricted && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-busy={opening}
                  title={
                    single?.title
                      ? "Edit “" + single.title + "” live on " + label
                      : "Start broadcasting visible edits to " + label
                  }
                  onClick={(event) => void edit(event.currentTarget)}
                >
                  {opening ? (
                    <LoaderCircle
                      size={14}
                      className="motion-safe:animate-spin"
                    />
                  ) : (
                    <Radio size={14} />
                  )}{" "}
                  Edit live
                </Button>
              )}
              {liveEdit && status?.tableMarks && (
                <LiveTools controller={controller} />
              )}
              {liveEdit && (
                <Button
                  size="sm"
                  variant={liveEdit.pointer ? "primary" : "ghost"}
                  className="justify-center @min-[25rem]:min-w-30"
                  aria-pressed={liveEdit.pointer}
                  aria-label="Show pointer"
                  title={"Show your pointer over the scene on " + label}
                  onClick={controller.togglePointer}
                >
                  <MousePointer2 size={14} />
                  <span className="@max-[25rem]:sr-only">
                    {liveEdit.pointer ? "Pointer on" : "Show pointer"}
                  </span>
                </Button>
              )}
            </div>
            {blank}
            {liveEdit ? (
              <Button
                size="sm"
                variant="ghost"
                className="ml-1 min-w-42 justify-center text-red-200 ring-1 ring-red-400/50 ring-inset"
                onClick={() => controller.stopLive()}
              >
                <Square size={13} /> Stop live
              </Button>
            ) : (
              <Button
                ref={previewButton}
                className="ml-1 min-w-42 justify-center"
                size="sm"
                variant={canSend ? "primary" : "ghost"}
                aria-busy={preparing === "preview"}
                disabled={previewDisabled}
                onClick={(event) => review(event.currentTarget)}
              >
                {preparing === "preview" ? (
                  <LoaderCircle
                    size={15}
                    className="motion-safe:animate-spin"
                  />
                ) : (
                  <ScanEye size={15} />
                )}
                {canSend ? "Preview for " + label : "Private preview"}
              </Button>
            )}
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
          review={(route) => {
            setRoutingFor(undefined);
            void request(status, false, route);
          }}
        />
      )}
      {frame && (frame.data || pages) && (
        <SceneDialog
          wide
          title={approved ? "Private preview for " + label : "Private preview"}
          close={dismiss}
        >
          <div className="flex flex-wrap items-start gap-4">
            <div className="min-w-0 flex-[3_1_30rem] space-y-3">
              {pages ? (
                <article
                  aria-label={
                    pages.source.message ? "Public text" : "Public handout"
                  }
                  tabIndex={0}
                  className="max-h-[55dvh] overflow-auto rounded-lg bg-ink-950 p-5 break-words text-ink-100"
                >
                  {!pages.source.message && (
                    <h3 className="mb-3 font-serif text-2xl">{pages.title}</h3>
                  )}
                  <p className="whitespace-pre-wrap text-base leading-relaxed">
                    {pages.text}
                  </p>
                </article>
              ) : (
                (approved ? sizes : [scene.canvas.join("/")]).map((size) => (
                  <figure key={size}>
                    <div
                      className="mx-auto flex w-full items-center justify-center overflow-hidden rounded bg-black"
                      style={{
                        aspectRatio: size,
                        maxHeight: "55dvh",
                        maxWidth: "calc(55dvh * " + size + ")",
                      }}
                    >
                      <div
                        className="relative"
                        style={{
                          aspectRatio: aspect,
                          width:
                            "min(100%,calc(" +
                            100 * aspect +
                            "% / (" +
                            size +
                            ")))",
                        }}
                      >
                        {!routing?.poster && (
                          <MediaPreview scene={scene} library={library} />
                        )}
                        <img
                          className="absolute inset-0 size-full object-contain"
                          src={"data:image/png;base64," + frame.data}
                          alt={"Public frame at " + size}
                        />
                      </div>
                    </div>
                    {approved && sizes.length > 1 && (
                      <figcaption className="mt-1 text-center text-xs text-ink-300">
                        {targets
                          .filter((s) => s.dimensions?.join("/") === size)
                          .map((s) => "Screen " + s.target)
                          .join(", ")}
                      </figcaption>
                    )}
                  </figure>
                ))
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
                <Audition
                  scene={
                    routing
                      ? {
                          ...scene,
                          tracks: scene.tracks?.filter(
                            (t) =>
                              !(t.video && routing.poster) &&
                              routing.tracks[t.id]?.length !== 0,
                          ),
                        }
                      : scene
                  }
                  library={library}
                />
              )}
              {approved ? (
                <>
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
                  This is what players would see. Connect and select a screen to
                  present.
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
              {approved && status && (
                <LiveCopies
                  key={approved.proof}
                  status={status}
                  controller={controller}
                  disabled={disabled}
                  saveCopy={onSaveCopy}
                />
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
                disabled={disabled || !!stale}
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
