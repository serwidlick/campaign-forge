import {
  AudioLines,
  Expand,
  LoaderCircle,
  Pencil,
  Shrink,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/Button";
import { CaptureButton } from "@/features/capture/CaptureBar";
import { ResumeTable } from "@/features/safety/ResumeTable";
import { EmergencyStop } from "@/features/scenes/EmergencyBlank";
import { EmergencyWarnings } from "./EmergencyWarnings";
import { SceneAlert } from "@/features/scenes/SceneAlert";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import type { ScreenSummary } from "@/lib/types";
import { ChannelsView } from "./ChannelsView";
import {
  CueList,
  SceneMix,
  ScreenList,
  ScreenWarning,
  toolButton,
} from "./NowPlayingParts";
import { CueWarning, PlayOrderNav, PlayOrderRail } from "./PlayOrder";
import { ScenePreview } from "./ScenePreview";
import { SceneControls } from "./SceneControls";
import { usePrivateRolls, useRunningScene } from "./use-running-scene";
import { choice } from "@/features/scenes/scene-style";
import { screenNames } from "./now-playing-screens";
import { usePlayOrder } from "./use-play-order";
import {
  usePlayback,
  type Controller,
  type PlaybackSession,
} from "./use-playback";
import { useSceneTarget, type SceneTarget } from "./use-scene-target";
import { useShowCue } from "./use-show-cue";
import { useQueuedShow } from "./use-queued-show";
import { PlayingTabs } from "./PlayingTabs";
import { PendingSwitches } from "./PendingSwitches";
import { VisualCueControls } from "./VisualCueControls";

function displayKey(epoch: string, screen: ScreenSummary) {
  return JSON.stringify([epoch, screen.target, screen.pairingRevision]);
}

function SceneChoice({
  live,
  disabled,
  view,
  protect,
}: {
  live: SceneTarget;
  disabled: boolean;
  view: (screen: ScreenSummary) => void;
  protect: (action: () => void, nextKey?: string) => void;
}) {
  const { scenes } = live.playback;
  return (
    <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink-300">
      Controlling
      <select
        className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-sm text-ink-100"
        aria-label="Playing scene"
        value={live.target?.key ?? ""}
        disabled={disabled}
        onChange={(e) => {
          const choice = scenes.find((o) => o.key === e.target.value);
          if (choice)
            protect(() => {
              live.choose(choice.key);
              if (choice.picture[0]) view(choice.picture[0]);
            }, choice.key);
        }}
      >
        {!live.target && (
          <option disabled value="">
            Choose a playing scene
          </option>
        )}
        {scenes.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Now playing: the scene, its volumes and cues, and every screen. */
export function NowPlayingDialog({
  playback,
  close,
  openScenes,
}: {
  playback: PlaybackSession;
  close: () => void;
  /** Opens Scenes, through its guards, when it is not already open. */
  openScenes?: () => Promise<boolean>;
}) {
  const live = useSceneTarget(playback);
  const toolError = useStore(playback.controller.state, (s) =>
    s.toolError?.source === "monitor" ? s.toolError.message : undefined,
  );
  const dice = usePrivateRolls(live);
  const cue = useShowCue(live, dice.pending);
  const leave = () => dice.protect(close);
  const displayed = cue.outgoing ?? live;
  const switching =
    !!cue.showing ||
    !!cue.outgoing ||
    !!displayed.target?.picture.some((s) => s.pendingPlayback);
  const mixerDisabled =
    switching ||
    !!displayed.target?.picture.some((s) => s.display === "sending");
  const running = useRunningScene(live, switching);
  const order = usePlayOrder({
    playingSceneId: cue.sceneId,
    targets: cue.targets,
    status: playback.status,
    openScenes,
    protect: dice.protect,
    close,
  });
  const [view, setView] = useState<"scene" | "channels">("scene");
  const [alerts, setAlerts] = useState<HTMLDivElement | null>(null);
  // Short two-column windows still need room for tools and the master level.
  const [shortView] = useState(() =>
    window.matchMedia("(min-width: 48rem) and (max-height: 46rem)"),
  );
  const [compact, setCompact] = useState(shortView.matches);
  useEffect(() => {
    const resize = () => setCompact(shortView.matches);
    shortView.addEventListener("change", resize);
    return () => shortView.removeEventListener("change", resize);
  }, [shortView]);
  const [large, setLarge] = useState(false);
  const [watched, watch] = useState(() => {
    const first =
      playback.screens.find((s) => cue.targets?.includes(s.target)) ??
      playback.screens[0];
    return first && playback.status
      ? displayKey(playback.status.epoch, first)
      : "";
  });
  // Changing the playing scene can take the GM from a mixer to a still.
  // Show the picture and its controls instead of an empty channel picker.
  if (view === "channels" && !displayed.target?.playback && !cue.following)
    setView("scene");
  const back = useRef<HTMLButtonElement>(null);
  const channelsLink = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // Move focus with the view, never on opening the dialog.
  useEffect(() => {
    if (!moved.current) return;
    (view === "channels" ? back : channelsLink).current?.focus();
  }, [view]);
  const show = (next: typeof view) => {
    moved.current = true;
    setView(next);
  };
  const { controller, status, pending, hasSpeakers, notice, error } = playback;
  const controls = useQueuedShow(
    order,
    cue,
    running,
    playback.blocked || playback.sending,
  );
  if (!status) return null;
  const { target } = displayed;
  const playing = target?.playback;
  const { scenes } = displayed.playback;
  const choosing =
    scenes.length > 1 || (!!scenes.length && !!displayed.chosen && !target);
  const viewed = playback.screens.find(
    (s) => displayKey(status.epoch, s) === watched,
  );
  const expanded = large && view === "scene" && !!viewed;
  const onScreens = cue.targets;
  const destination = onScreens && "On " + screenNames(onScreens);
  // Each column contains its own positioned content (including sr-only labels).
  // When stacked, both panes grow with their content and scroll together.
  const pane =
    "relative flex min-w-0 flex-col " +
    (expanded
      ? "@min-[60rem]/now:min-h-0 @min-[60rem]/now:overflow-y-auto"
      : "@min-[46rem]/now:min-h-0 @min-[46rem]/now:overflow-y-auto");
  return (
    <SceneDialog
      title="Now playing"
      flush
      tall={expanded}
      width={
        expanded
          ? "now-playing w-[calc(100vw-2rem)] h-[calc(100dvh-2rem)]"
          : "now-playing w-[min(calc(100vw-2rem),80rem)] h-[min(90dvh,60rem)]"
      }
      titleClassName="text-sm font-semibold text-ink-100 max-[27rem]:sr-only"
      headerClassName="min-h-[46px] gap-x-2 gap-y-1.5 px-2 py-2 sm:gap-x-3 sm:px-4"
      close={leave}
      onDismiss={expanded ? () => setLarge(false) : leave}
      // Alt+1 to 9 anywhere in the dialog, in either view: the cues listed
      // on the right, for every screen playing the scene.
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          setLarge(false);
          return;
        }
        if (
          !event.defaultPrevented &&
          !mixerDisabled &&
          !playback.blocked &&
          !playback.sending
        )
          live.shortcut(event);
      }}
      lead={
        <div className="order-last flex min-h-[29px] min-w-0 basis-full items-center gap-2 min-[60rem]:order-none min-[60rem]:basis-0 min-[60rem]:grow">
          <PlayOrderNav {...controls} />
          <p
            role="status"
            title={destination}
            className="ml-auto w-[6.5rem] shrink-0 truncate text-right text-xs text-emerald-300 sm:w-36"
          >
            {onScreens && onScreens.length > 2
              ? "On " + onScreens.length + " screens"
              : destination}
          </p>
        </div>
      }
      emergency={
        <div className="ml-auto flex flex-wrap items-center gap-x-1.5 gap-y-1.5 sm:gap-x-4">
          <ResumeTable />
          <CaptureButton spot="dialog" />
          <button
            type="button"
            className="shrink-0 rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-200 hover:bg-ink-800"
            onClick={() => void controller.blank(status, 0)}
          >
            Blank all screens
          </button>
          <EmergencyStop controller={controller} compact />
        </div>
      }
    >
      {dice.leaving && (
        <SceneDialog title="Discard private rolls?" close={dice.stay}>
          <p>
            The dice you haven't shown will be lost. Published results will stay
            on screen.
          </p>
          <div className="flex justify-end gap-3">
            <button className={choice} data-scene-focus onClick={dice.stay}>
              Cancel
            </button>
            <button
              className={choice + " bg-ember-500/15 text-ember-300"}
              onClick={dice.leave}
            >
              Discard rolls
            </button>
          </div>
        </SceneDialog>
      )}
      <div className="relative z-20 h-0 shrink-0">
        <div
          ref={setAlerts}
          className="absolute inset-x-2 top-2 mx-auto flex max-h-[30dvh] w-fit max-w-[min(30rem,calc(100%-1rem))] flex-col items-center gap-2 overflow-y-auto overscroll-contain"
        >
          <EmergencyWarnings controller={controller} />
          {notice && (
            <p
              role="status"
              className="rounded-lg border border-amber-400/40 bg-ink-900 px-3 py-2 text-xs text-amber-200 shadow-lg"
            >
              {notice}
            </p>
          )}
          {error && (
            <SceneAlert
              inline
              message={error}
              dismiss={() => playback.setError("")}
            />
          )}
          <CueWarning {...controls} />
          {toolError && (
            <SceneAlert
              inline
              message={toolError}
              dismissLabel="Dismiss tool error"
              dismiss={() =>
                controller.state.setState({ toolError: undefined })
              }
            />
          )}
          {playback.screens.map((screen) => (
            <ScreenWarning
              key={displayKey(status.epoch, screen)}
              screen={screen}
            />
          ))}
        </div>
      </div>
      <div
        className={
          "@container/now relative min-h-0 flex-1 overflow-y-auto " +
          (expanded
            ? "max-[62rem]:[scrollbar-gutter:stable]"
            : "max-[48rem]:[scrollbar-gutter:stable]")
        }
      >
        <div
          className={
            expanded
              ? "grid h-full grid-cols-1 grid-rows-[auto_1fr] @min-[60rem]/now:grid-cols-[minmax(0,1fr)_19.75rem] @min-[60rem]/now:grid-rows-1"
              : "grid min-h-full @min-[46rem]/now:h-full @min-[46rem]/now:grid-cols-[minmax(0,1fr)_19.75rem]" +
                (order.queue
                  ? " @max-[46rem]/now:grid-rows-[auto_auto_1fr] @min-[46rem]/now:grid-rows-[auto_minmax(min(12rem,40%),1fr)] @min-[58rem]/now:grid-cols-[14rem_minmax(0,1fr)_19.75rem] @min-[58rem]/now:grid-rows-1"
                  : " @max-[46rem]/now:grid-rows-[auto_1fr]")
          }
        >
          {!expanded && <PlayOrderRail {...controls} />}
          <div
            className={
              pane +
              (expanded
                ? " gap-2 p-2 sm:p-3"
                : " gap-2.5 px-3 py-3 @min-[62rem]/now:px-5")
            }
          >
            {choosing && (
              <SceneChoice
                live={displayed}
                protect={dice.protect}
                disabled={controls.disabled}
                view={(screen) => watch(displayKey(status.epoch, screen))}
              />
            )}
            {view === "channels" ? (
              <div className="contents" inert={!!cue.outgoing}>
                <ChannelsView
                  key={target?.key}
                  live={displayed}
                  back={() => show("scene")}
                  backRef={back}
                  switching={mixerDisabled}
                />
              </div>
            ) : playback.screens.length ? (
              <>
                <div className="@container/monitor flex min-h-8 min-w-0 items-center gap-1.5">
                  <select
                    aria-label="Viewing screen"
                    value={viewed ? watched : ""}
                    className="max-w-[60%] shrink-0 rounded-md border border-ink-700 bg-ink-900 px-1 py-1.5 text-xs text-ink-100"
                    onChange={(e) => watch(e.target.value)}
                  >
                    {!viewed && (
                      <option value="" disabled>
                        Choose a screen
                      </option>
                    )}
                    {playback.screens.map((s) => {
                      const key = displayKey(status.epoch, s);
                      return (
                        <option key={key} value={key}>
                          Watching Screen {s.target}
                        </option>
                      );
                    })}
                  </select>
                  <h3
                    title={viewed?.title ?? viewed?.playback?.name}
                    className="min-w-0 flex-1 truncate font-serif text-base font-bold leading-tight text-ink-100"
                  >
                    {viewed &&
                      (viewed.title ??
                        viewed.playback?.name ??
                        (viewed.display === "blank" ? "Blank" : ""))}
                  </h3>
                  {order.openPlaying &&
                    viewed &&
                    cue.targets?.includes(viewed.target) && (
                      <button
                        type="button"
                        aria-label="Open in Scenes"
                        title="Open the saved scene in Scenes"
                        className="grid size-7 shrink-0 place-items-center rounded text-ink-300 enabled:hover:bg-ink-800 enabled:hover:text-ink-100 disabled:opacity-40"
                        disabled={mixerDisabled}
                        onClick={order.openPlaying}
                      >
                        <Pencil size={14} aria-hidden />
                      </button>
                    )}
                  <button
                    type="button"
                    className={toolButton + " ml-auto text-xs"}
                    aria-expanded={expanded}
                    disabled={!viewed}
                    title={expanded ? "Restore view (Esc)" : "Expand view"}
                    onClick={() => setLarge(!expanded)}
                  >
                    {expanded ? <Shrink size={14} /> : <Expand size={14} />}
                    <span className="@max-[23rem]/monitor:sr-only">
                      {expanded ? "Restore view" : "Expand view"}
                    </span>
                  </button>
                </div>
                {viewed ? (
                  <ScenePreview
                    key={watched}
                    controller={controller}
                    status={status}
                    screen={viewed}
                    targets={cue.outgoing ? undefined : running.targets}
                    map={running.map}
                    failed={running.failed}
                    blocked={running.disabled || !!running.restriction}
                  />
                ) : (
                  <p role="status">
                    The screen connection changed. Choose a screen to resume
                    viewing.
                  </p>
                )}
                {(target || (viewed?.sceneId && !viewed.playback)) && (
                  <div className="flex min-w-0 shrink-0 flex-col gap-1">
                    <div className="flex h-5 shrink-0 items-center gap-1.5 text-xs text-ink-300">
                      {target && (
                        <>
                          <span>Controlling</span>
                          <span
                            className="min-w-0 flex-1 truncate font-semibold text-ink-100"
                            title={target.label}
                          >
                            {target.playback?.name ??
                              target.picture[0]?.title ??
                              "Untitled scene"}
                          </span>
                          <span className="shrink-0 text-emerald-300">
                            {target.targets.length > 1 ? "Screens " : "Screen "}
                            {target.targets.join(", ")}
                          </span>
                        </>
                      )}
                    </div>
                    <SceneMix
                      key={target?.key}
                      live={displayed}
                      compact={expanded || compact}
                      switching={mixerDisabled}
                    />
                  </div>
                )}
              </>
            ) : (
              !choosing &&
              !notice && (
                <p>
                  {pending
                    ? "Keeping the current scene until every screen is ready."
                    : hasSpeakers
                      ? "No scene media playing. You can still adjust each screen’s speaker settings."
                      : "No scene media playing."}
                </p>
              )
            )}
          </div>
          <aside
            aria-label="Cues and screens"
            className={
              pane +
              " gap-3 border-ink-800 bg-ink-900 p-3 " +
              (expanded
                ? "@max-[60rem]/now:border-t @min-[60rem]/now:border-l @min-[46rem]/now:@max-[60rem]/now:grid @min-[46rem]/now:@max-[60rem]/now:grid-cols-2 @min-[46rem]/now:@max-[60rem]/now:items-start"
                : "@max-[46rem]/now:border-t @min-[46rem]/now:border-l")
            }
          >
            <div className="relative flex min-w-0 flex-col gap-2 @min-[46rem]/now:min-h-[min(12rem,100%)] @min-[46rem]/now:flex-1">
              <PendingSwitches key={status.epoch} playback={playback} />
              <div className="contents" inert={!!cue.outgoing}>
                <PlayingTabs
                  live={displayed}
                  hasControls={
                    !!target?.picture.some(
                      (s) =>
                        s.countdowns?.length ||
                        s.encounterIds?.length ||
                        s.canAdvanceDay,
                    ) ||
                    !!running.map.confirmed?.items.some(
                      (i) =>
                        !i.hidden &&
                        ["progress", "dice", "date"].includes(i.kind),
                    )
                  }
                  scene={
                    target && (
                      <SceneControls
                        key={target.key}
                        live={displayed}
                        dice={dice}
                        running={running}
                        switching={switching}
                        watch={(screen) =>
                          watch(displayKey(status.epoch, screen))
                        }
                      />
                    )
                  }
                  visuals={
                    <VisualCueControls
                      key={status.epoch}
                      alerts={alerts}
                      live={displayed}
                      switching={switching}
                    />
                  }
                  sounds={
                    <CueList live={displayed} switching={mixerDisabled} />
                  }
                />
              </div>
            </div>
            <div
              className={
                "flex shrink-0 flex-col gap-1 border-ink-800 @max-[46rem]/now:order-first " +
                (expanded
                  ? "@min-[60rem]/now:border-t @min-[60rem]/now:pt-2"
                  : "@min-[46rem]/now:border-t @min-[46rem]/now:pt-2")
              }
            >
              <ScreenList playback={playback} />
              {/* The speaker rows stay put when the link transfers focus to Back. */}
              <div className="flex h-7">
                {view === "scene" && playing && (
                  <button
                    ref={channelsLink}
                    disabled={mixerDisabled}
                    type="button"
                    className={toolButton + " text-xs"}
                    onClick={() => show("channels")}
                  >
                    All channels
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </SceneDialog>
  );
}

export function NowPlaying({
  controller,
  openScenes,
  persistent = false,
}: {
  controller: Controller;
  /** Opens Scenes through its guards; resolves false if one refuses. */
  openScenes?: () => Promise<boolean>;
  /**
   * The Scenes safety bar's outlined button. It stays in place while nothing
   * plays, and is disabled only without a screen status.
   */
  persistent?: boolean;
}) {
  const playback = usePlayback(controller);
  const [open, setOpen] = useState(false);
  const { status, screens, pending, failed, playing, hasSpeakers, setError } =
    playback;
  // usePlayback includes only connected screens. Keep an open dialog
  // available through a disconnect so the GM can still see its controls.
  if (!persistent && (!status || (!open && !screens.length))) return null;
  const presenting =
    playing.length > 0 ||
    screens.some(
      (s) =>
        (s.sceneId != null || s.visualCues?.length) && s.display === "showing",
    );
  const idle = !presenting && !hasSpeakers && !pending && !failed;
  const indicator = !status
    ? "Host a table to play scenes on screens"
    : failed
      ? "Check playback"
      : pending
        ? "Buffering…"
        : idle
          ? "Nothing is playing on a screen"
          : "Scene controls, queue, live mix and speakers";
  const icon = failed ? (
    <TriangleAlert size={14} className="text-amber-300" />
  ) : pending ? (
    <LoaderCircle
      size={14}
      className="text-amber-300 motion-safe:animate-spin"
    />
  ) : (
    <AudioLines size={14} className={presenting ? "text-emerald-300" : ""} />
  );
  const show = () => {
    setError("");
    setOpen(true);
  };
  return (
    <>
      {persistent ? (
        <button
          type="button"
          title={indicator}
          aria-description={indicator}
          aria-haspopup="dialog"
          disabled={!status}
          className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-[7px] border border-ink-700 px-3 whitespace-nowrap text-ink-200 enabled:hover:bg-ink-800 disabled:cursor-not-allowed disabled:text-ink-500 @max-[28rem]:px-2"
          onClick={show}
        >
          {icon}
          <span className="@max-[28rem]:sr-only">Now playing</span>
        </button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          title={indicator}
          aria-description={indicator}
          className="shrink-0"
          aria-haspopup="dialog"
          onClick={show}
        >
          {icon}
          Now playing
        </Button>
      )}
      {open && (
        <NowPlayingDialog
          playback={playback}
          close={() => setOpen(false)}
          openScenes={openScenes}
        />
      )}
    </>
  );
}
