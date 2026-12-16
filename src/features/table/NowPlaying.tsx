import { AudioLines, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { EmergencyStop } from "@/features/scenes/EmergencyBlank";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { ChannelsView } from "./ChannelsView";
import { CueList, SceneMix, ScreenList } from "./NowPlayingParts";
import { PlayOrderNav, PlayOrderRail } from "./PlayOrder";
import { ScenePreview } from "./ScenePreview";
import { usePlayOrder } from "./use-play-order";
import {
  usePlayback,
  type Controller,
  type PlaybackSession,
} from "./use-playback";
import { useSceneTarget, type SceneTarget } from "./use-scene-target";
import { screenNames, useShowCue } from "./use-show-cue";

function SceneChoice({ live }: { live: SceneTarget }) {
  const { scenes, blocked, sending } = live.playback;
  return (
    <label className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink-300">
      Playing scene
      <select
        className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-2 py-1.5 text-sm text-ink-100"
        value={live.target?.key ?? ""}
        disabled={blocked || sending}
        onChange={(e) => live.choose(e.target.value)}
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
  const cue = useShowCue(live);
  const order = usePlayOrder({
    playingSceneId: cue.sceneId,
    openScenes,
    close,
  });
  const [view, setView] = useState<"scene" | "channels">("scene");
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
  const playing = target?.group[0]!.playback;
  // Scenes, on the scene the screens show: staged through Run session when
  // it is in the play order, otherwise Scenes as it is.
  const entry = order.queue?.find(
    (e) => e.cue.sceneId === cue.sceneId && !e.missing,
  );
  const openScene = entry
    ? () => order.openInScenes(entry)
    : openScenes
      ? () => {
          close();
          void openScenes();
        }
      : order.queue
        ? close
        : undefined;
  const choosing =
    scenes.length > 1 || (!!scenes.length && !!live.chosen && !target);
  // A scene without audio or video has no playback. Show it all the same,
  // by the name its screens report and the saved scene's picture.
  const shown = cue.silent
    ? (status.screens ?? []).filter((s) => cue.targets!.includes(s.target))
    : [];
  const saved = order.queue?.find((e) => e.cue.sceneId === cue.sceneId)?.scene;
  const still = shown.length
    ? {
        sceneId: cue.sceneId!,
        name: saved?.name ?? shown[0]!.title ?? "Scene",
        // A live copy on a screen is not the saved picture.
        revision: shown.some((s) => s.variant) ? undefined : saved?.revision,
      }
    : undefined;
  const onScreens = target
    ? target.group.map((s) => s.target)
    : still && cue.targets;
  return (
    <SceneDialog
      title="Now playing"
      flush
      width="now-playing w-[min(calc(100vw-2rem),64rem)] min-[48rem]:h-[min(90dvh,40rem)]"
      close={close}
      // Alt+1 to 9 anywhere in the dialog, in either view: the cues listed
      // on the right, for every screen playing the scene.
      onKeyDown={(event) => {
        if (!event.defaultPrevented) live.shortcut(event);
      }}
      lead={
        <PlayOrderNav
          order={order}
          cue={cue}
          disabled={playback.blocked || playback.sending}
        />
      }
      emergency={
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {notice ? (
            <p role="status" className="text-xs text-amber-200">
              {notice}
            </p>
          ) : (
            onScreens && (
              <p className="text-xs text-emerald-300">
                {"On " + screenNames(onScreens)}
              </p>
            )
          )}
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
      <div className="@container/now min-h-0 flex-1 [overflow-y:auto]">
        <div className="grid @min-[46rem]/now:h-full @min-[46rem]/now:grid-cols-[minmax(0,1fr)_19.75rem] @min-[58rem]/now:grid-cols-[8rem_minmax(0,1fr)_19.75rem]">
          {/* Narrower dialogs keep Previous and Next in the top bar only. */}
          <div className="hidden min-h-0 @min-[58rem]/now:grid">
            <PlayOrderRail
              order={order}
              cue={cue}
              disabled={playback.blocked || playback.sending}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-3 px-4 pb-4 pt-[18px] @min-[62rem]/now:px-5 @min-[46rem]/now:min-h-0 @min-[46rem]/now:overflow-y-auto">
            {error && (
              <p role="alert" className="text-red-300">
                {error}
              </p>
            )}
            {cue.refused && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-xs text-amber-200"
              >
                <p className="min-w-0 flex-1 basis-60">{cue.refused.reason}</p>
                {cue.refused.confirm && (
                  <>
                    <button
                      type="button"
                      className="shrink-0 rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-100 hover:bg-ink-800"
                      onClick={() => void cue.show(cue.refused!.entry, true)}
                    >
                      Show anyway
                    </button>
                    <button
                      type="button"
                      className="shrink-0 rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-100 hover:bg-ink-800"
                      onClick={cue.dismiss}
                    >
                      Cancel
                    </button>
                  </>
                )}
                {order.queue && (
                  <button
                    type="button"
                    className="shrink-0 rounded-[7px] border border-ink-700 px-3 py-[5px] text-ink-100 hover:bg-ink-800"
                    onClick={() => order.openInScenes(cue.refused!.entry)}
                  >
                    Open in Scenes
                  </button>
                )}
              </div>
            )}
            {order.error && (
              <p className="text-xs text-amber-200">
                Play order unavailable · {order.error}
              </p>
            )}
            {choosing && <SceneChoice live={live} />}
            {view === "channels" ? (
              <ChannelsView
                key={target?.key}
                live={live}
                back={() => show("scene")}
                backRef={back}
              />
            ) : playing ? (
              <>
                <h3 className="min-w-0 break-words font-serif text-lg font-bold leading-tight text-ink-100">
                  {playing.name}
                </h3>
                <ScenePreview
                  key={target!.key}
                  controller={controller}
                  sceneId={playing.sceneId}
                  revision={playing.revision}
                  name={playing.name}
                  targets={cue.targets}
                  openInScenes={openScene}
                />
                <SceneMix live={live} />
              </>
            ) : still ? (
              <>
                <h3 className="min-w-0 break-words font-serif text-lg font-bold leading-tight text-ink-100">
                  {still.name}
                </h3>
                <ScenePreview
                  key={still.sceneId}
                  controller={controller}
                  sceneId={still.sceneId}
                  revision={still.revision}
                  name={still.name}
                  targets={cue.targets}
                  openInScenes={openScene}
                />
                <p className="text-xs text-ink-400">
                  This scene has no audio or video to mix.
                  {hasSpeakers &&
                    " You can still adjust each screen’s speaker settings."}
                </p>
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
            className="flex min-w-0 flex-col gap-3.5 border-t border-ink-800 bg-ink-900 p-4 @min-[46rem]/now:min-h-0 @min-[46rem]/now:overflow-y-auto @min-[46rem]/now:border-l @min-[46rem]/now:border-t-0"
          >
            <CueList live={live} />
            <div
              className={
                "mt-auto flex flex-col gap-2.5" +
                (live.state ? " border-t border-ink-800 pt-3.5" : "")
              }
            >
              <ScreenList playback={playback} />
              {view === "scene" && target && (
                <button
                  ref={channelsLink}
                  type="button"
                  className="self-start rounded text-xs text-ink-300 underline-offset-2 hover:text-ink-100 hover:underline"
                  onClick={() => show("channels")}
                >
                  All channels
                </button>
              )}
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
  const { status, pending, failed, playing, hasSpeakers, setError } = playback;
  const idle = !playing.length && !hasSpeakers && !pending && !failed;
  if (!persistent && (!status || (idle && !open))) return null;
  const indicator = !status
    ? "Host a table to play scenes on screens"
    : failed
      ? "Check playback"
      : pending
        ? "Buffering…"
        : idle
          ? "Nothing is playing on a screen"
          : "Live mix and speaker settings";
  const icon = failed ? (
    <TriangleAlert size={14} className="text-amber-300" />
  ) : pending ? (
    <LoaderCircle
      size={14}
      className="text-amber-300 motion-safe:animate-spin"
    />
  ) : (
    <AudioLines
      size={14}
      className={playing.length ? "text-emerald-300" : ""}
    />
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
          {/* Idle shows the name alone; a state shows its icon. A
            phone-width header shows the icon alone. */}
          {status && !idle ? (
            icon
          ) : (
            <AudioLines size={15} className="hidden @max-[28rem]:block" />
          )}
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
