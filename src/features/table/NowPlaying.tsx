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
import { EmergencyStop } from "@/features/scenes/EmergencyBlank";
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
import { LiveCountdowns } from "./LiveCountdowns";
import { screenNames } from "./now-playing-screens";
import { usePlayOrder } from "./use-play-order";
import {
  usePlayback,
  type Controller,
  type PlaybackSession,
} from "./use-playback";
import { useSceneTarget, type SceneTarget } from "./use-scene-target";
import { useShowCue } from "./use-show-cue";
import { VisualCueControls } from "./VisualCueControls";

function displayKey(epoch: string, screen: ScreenSummary) {
  return JSON.stringify([epoch, screen.target, screen.pairingRevision]);
}

function SceneChoice({
  live,
  disabled,
  view,
}: {
  live: SceneTarget;
  disabled: boolean;
  view: (screen: ScreenSummary) => void;
}) {
  const { scenes } = live.playback;
  return (
    <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink-300">
      Playing scene
      <select
        className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-sm text-ink-100"
        value={live.target?.key ?? ""}
        disabled={disabled}
        onChange={(e) => {
          const choice = scenes.find((o) => o.key === e.target.value);
          live.choose(e.target.value);
          if (choice?.picture[0]) view(choice.picture[0]);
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
  const cue = useShowCue(live);
  const order = usePlayOrder({
    playingSceneId: cue.sceneId,
    targets: cue.targets,
    status: playback.status,
    openScenes,
    close,
  });
  const [view, setView] = useState<"scene" | "channels">("scene");
  const [alerts, setAlerts] = useState<HTMLDivElement | null>(null);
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
  if (view === "channels" && !live.target?.playback) setView("scene");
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
  const { controller, status, scenes, pending, hasSpeakers, notice, error } =
    playback;
  if (!status) return null;
  const { target } = live;
  const playing = target?.playback;
  const controls = {
    order,
    cue,
    disabled: playback.blocked || playback.sending || !!cue.showing,
  };
  const choosing =
    scenes.length > 1 || (!!scenes.length && !!live.chosen && !target);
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
          : "now-playing w-[min(calc(100vw-2rem),70rem)] h-[90dvh] min-[48rem]:h-[min(90dvh,40rem)]"
      }
      headerClassName="min-h-[46px] gap-x-2 gap-y-1.5 px-2 py-2 sm:gap-x-3 sm:px-4"
      close={close}
      onDismiss={expanded ? () => setLarge(false) : close}
      // Alt+1 to 9 anywhere in the dialog, in either view: the cues listed
      // on the right, for every screen playing the scene.
      onKeyDown={(event) => {
        if (expanded && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          setLarge(false);
          return;
        }
        if (!event.defaultPrevented) live.shortcut(event);
      }}
      lead={
        <div className="order-last flex min-h-[29px] min-w-0 basis-full items-center gap-2 min-[60rem]:order-none min-[60rem]:basis-0 min-[60rem]:grow">
          <PlayOrderNav {...controls} />
          <p
            role="status"
            title={notice || destination}
            className={
              "ml-auto w-[6.5rem] shrink-0 truncate text-right text-xs sm:w-36 " +
              (notice ? "text-amber-200" : "text-emerald-300")
            }
          >
            {notice ||
              (onScreens && onScreens.length > 2
                ? "On " + onScreens.length + " screens"
                : destination)}
          </p>
        </div>
      }
      emergency={
        <div className="ml-auto flex flex-wrap items-center gap-x-1.5 gap-y-1.5 sm:gap-x-4">
          <button
            type="button"
            className="shrink-0 rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-200 hover:bg-ink-800"
            onClick={() => void controller.blank(status, 0)}
          >
            Blank all
          </button>
          <EmergencyStop controller={controller} compact />
        </div>
      }
    >
      <div className="relative z-20 h-0 shrink-0">
        <div
          ref={setAlerts}
          className="absolute inset-x-2 top-2 mx-auto flex max-h-[30dvh] w-fit max-w-[min(30rem,calc(100%-1rem))] flex-col items-center gap-2 overflow-y-auto overscroll-contain"
        >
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
      <div className="@container/now relative min-h-0 flex-1 overflow-y-auto">
        <div
          className={
            expanded
              ? "grid h-full grid-cols-1 grid-rows-[1fr_auto] @min-[60rem]/now:grid-cols-[minmax(0,1fr)_19.75rem] @min-[60rem]/now:grid-rows-1"
              : "grid min-h-full @min-[46rem]/now:h-full @min-[46rem]/now:grid-cols-[minmax(0,1fr)_19.75rem]" +
                (order.queue
                  ? " @max-[46rem]/now:grid-rows-[auto_1fr_auto] @min-[46rem]/now:grid-rows-[auto_minmax(min(12rem,40%),1fr)] @min-[58rem]/now:grid-cols-[14rem_minmax(0,1fr)_19.75rem] @min-[58rem]/now:grid-rows-1"
                  : " @max-[46rem]/now:grid-rows-[1fr_auto]")
          }
        >
          {!expanded && <PlayOrderRail {...controls} />}
          <div
            className={
              pane +
              (expanded
                ? " gap-2 p-2 sm:p-3"
                : " gap-3 px-4 pb-4 pt-[18px] @min-[62rem]/now:px-5")
            }
          >
            {choosing && (
              <SceneChoice
                live={live}
                disabled={controls.disabled}
                view={(screen) => watch(displayKey(status.epoch, screen))}
              />
            )}
            {view === "channels" ? (
              <ChannelsView
                key={target?.key}
                live={live}
                back={() => show("scene")}
                backRef={back}
              />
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
                          Viewing Screen {s.target}
                        </option>
                      );
                    })}
                  </select>
                  <h3 className="min-w-0 truncate font-serif text-base font-bold leading-tight text-ink-100">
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
                        disabled={!!cue.showing}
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
                    title={
                      expanded ? "Restore preview (Esc)" : "Expand preview"
                    }
                    onClick={() => setLarge(!expanded)}
                  >
                    {expanded ? <Shrink size={14} /> : <Expand size={14} />}
                    <span className="@max-[23rem]/monitor:sr-only">
                      {expanded ? "Restore preview" : "Expand preview"}
                    </span>
                  </button>
                </div>
                {viewed ? (
                  <ScenePreview
                    key={watched}
                    controller={controller}
                    status={status}
                    screen={viewed}
                    targets={cue.targets}
                  />
                ) : (
                  <p role="status">
                    The screen connection changed. Choose a screen to resume
                    viewing.
                  </p>
                )}
                {viewed?.countdowns?.length && viewed.presentationId ? (
                  <LiveCountdowns
                    key={viewed.presentationId}
                    controller={controller}
                    epoch={status.epoch}
                    screens={playback.screens.filter(
                      (s) => s.presentationId === viewed.presentationId,
                    )}
                    disabled={controls.disabled}
                    setError={playback.setError}
                  />
                ) : null}
                {playing ? (
                  <SceneMix live={live} compact={expanded} />
                ) : (
                  viewed?.sceneId &&
                  !viewed.playback &&
                  !expanded && (
                    <p className="text-xs text-ink-400">
                      This scene has no audio or video to mix.
                      {hasSpeakers &&
                        " You can still adjust each screen’s speaker settings."}
                    </p>
                  )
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
              " gap-3.5 border-ink-800 bg-ink-900 p-4 " +
              (expanded
                ? "@max-[60rem]/now:border-t @min-[60rem]/now:border-l"
                : "@max-[46rem]/now:border-t @min-[46rem]/now:border-l")
            }
          >
            <VisualCueControls
              key={status.epoch}
              alerts={alerts}
              live={live}
              switching={!!cue.showing}
            />
            <CueList live={live} />
            <div className="mt-auto flex flex-col gap-2.5 border-t border-ink-800 pt-3.5 first:border-0 first:pt-0">
              <ScreenList playback={playback} />
              {/* The speaker rows stay put when the link transfers focus to Back. */}
              <div className="flex h-4">
                {view === "scene" && playing && (
                  <button
                    ref={channelsLink}
                    type="button"
                    className="rounded text-xs text-ink-300 underline-offset-2 hover:text-ink-100 hover:underline"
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
      (s) => (s.sceneId || s.visualCues?.length) && s.display === "showing",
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
          : "Scene queue, live mix and speaker settings";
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
