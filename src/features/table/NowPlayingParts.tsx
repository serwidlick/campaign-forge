import {
  ChevronUp,
  Ellipsis,
  MonitorOff,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  TriangleAlert,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { SceneAlert } from "@/features/scenes/SceneAlert";
import { channelLabel } from "@/features/scenes/channel-label";
import type {
  PlaybackControl,
  PlaybackGroup,
  ScreenSummary,
} from "@/lib/types";
import { cueActive, sharedGroups, trackMute } from "./playback-mix";
import { Slider } from "./PlaybackSlider";
import { playlistQueue } from "./playlist-queue";
import { displayLabel } from "./screen-status";
import type { PlaybackSession } from "./use-playback";
import type { SceneTarget } from "./use-scene-target";

/** A small square icon button, as the group transport uses. */
export const squareButton =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] border border-ink-700 bg-ink-850 text-ink-200 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40";

/** A bordered text button; pressed toggles take the accent. */
export const toolButton =
  "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] border border-ink-700 bg-ink-850 px-2.5 text-ink-200 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:border-ember-400 aria-pressed:text-ember-300";

/** A quiet icon button for a row. */
const rowIcon =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40";

const screenAction =
  "inline-flex h-7 items-center justify-self-start gap-1.5 whitespace-nowrap rounded-md px-1.5 text-ink-200 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40";

/** A cell of the volume block: name and buttons, one line of text, slider. */
function Cell({
  name,
  buttons,
  detail,
  title,
  children,
}: {
  name: string;
  buttons?: ReactNode;
  detail: string;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={name}
      className="flex min-w-0 grow shrink-0 basis-full snap-start flex-col px-2.5 pt-3.5 pb-1 shadow-[-1px_0_0_var(--color-ink-800)] @min-[19.5rem]/mix:basis-1/2 @min-[31.5rem]/mix:basis-1/3 @min-[31.5rem]/mix:px-3.5 @min-[42rem]/mix:basis-1/4"
    >
      <div className="flex h-7 min-w-0 items-center justify-between gap-1.5">
        <strong className="min-w-0 truncate font-semibold" title={name}>
          {name}
        </strong>
        {buttons && <div className="flex shrink-0 gap-1">{buttons}</div>}
      </div>
      <p
        className="mt-1.5 h-[18px] truncate text-xs leading-[18px] text-ink-300"
        title={title ?? detail}
      >
        {detail}
      </p>
      <div className="mt-1 flex h-7 items-center">{children}</div>
    </div>
  );
}

/** Names joined for reading: "A", "A and B", "A, B and C". */
function listed(names: string[]) {
  return names.length < 2
    ? names.join("")
    : names.slice(0, -1).join(", ") + " and " + names.at(-1);
}

function GroupCell({
  live,
  group,
  copies,
  disabled,
}: {
  live: SceneTarget;
  group: PlaybackGroup;
  copies: PlaybackGroup[];
  disabled: boolean;
}) {
  const { mixes, send, state } = live;
  const paused = copies.every((g) => g.paused);
  const mixedPause = !paused && copies.some((g) => g.paused);
  const playlist =
    group.mode === "playlist" ? playlistQueue(mixes, send, group) : undefined;
  const queue = playlist && !playlist.mixed ? playlist : undefined;
  const tracks = state!.common.filter((t) => t.groupId === group.id);
  // Plain text: choosing a track or a sound is done in All channels.
  let detail: string;
  if (group.mode === "playlist") {
    const index = queue?.queue.findIndex((t) => t.id === queue.current) ?? -1;
    detail = !playlist
      ? "No tracks"
      : playlist.mixed
        ? "Screens are on different tracks"
        : index < 0
          ? playlist.status
          : queue!.queue[index]!.name +
            " · " +
            (index + 1) +
            " of " +
            queue!.queue.length;
  } else if (group.mode === "together") {
    const states = tracks.map((t) => ({ t, ...trackMute(mixes, t) }));
    const on = states.filter((s) => !s.muted && !s.partialMute);
    const some = states.filter((s) => s.partialMute);
    detail = !tracks.length
      ? "No tracks"
      : [
          on.map((s) => s.t.name).join(", "),
          some.length
            ? some.map((s) => s.t.name).join(", ") + " on some screens"
            : "",
        ]
          .filter(Boolean)
          .join(" · ") || "All muted";
  } else detail = group.duckMusic ? "Lowers the music" : "Cue sounds";
  return (
    <Cell
      name={group.name}
      detail={detail}
      buttons={
        <>
          {group.mode === "playlist" && (
            <button
              type="button"
              className={squareButton}
              disabled={!queue?.previous}
              aria-label={"Previous track in " + group.name}
              title="Previous track"
              onClick={() => queue?.jump(queue.previous)}
            >
              <SkipBack size={14} />
            </button>
          )}
          {group.mode !== "cues" && (
            <button
              type="button"
              className={squareButton}
              disabled={disabled}
              aria-label={(paused ? "Resume " : "Pause ") + group.name}
              title={
                mixedPause
                  ? "Paused on some screens. Click to pause on all."
                  : paused
                    ? "Resume"
                    : "Pause"
              }
              onClick={() =>
                send({ op: "groupPause", trackId: group.id, muted: !paused })
              }
            >
              {paused ? <Play size={14} /> : <Pause size={14} />}
            </button>
          )}
          {group.mode === "playlist" && (
            <button
              type="button"
              className={squareButton}
              disabled={!queue?.next}
              aria-label={"Next track in " + group.name}
              title="Next track"
              onClick={() => queue?.jump(queue.next)}
            >
              <SkipForward size={14} />
            </button>
          )}
        </>
      }
    >
      <Slider
        hideLabel
        look="mix"
        label={group.name + " volume"}
        value={copies.map((g) => 100 * g.level)}
        commit={(v) => send({ op: "group", trackId: group.id, value: v / 100 })}
      />
    </Cell>
  );
}

/** A video soundtrack stays attached to its picture. */
function SoundtrackCells({ live }: { live: SceneTarget }) {
  const { mixes, send, state } = live;
  return state!.channels
    .filter(({ track }) => track.kind === "video")
    .map(({ track, label, copies }) => {
      const { muted, partialMute } = trackMute(mixes, track);
      return (
        <Cell
          key={track.id}
          name={label}
          detail={
            partialMute
              ? "Muted on some screens"
              : muted
                ? "Muted"
                : "Video sound"
          }
          buttons={
            <button
              type="button"
              className={squareButton + (muted ? " text-red-300" : "")}
              aria-label={
                partialMute
                  ? "Mute " + label + " on all selected screens"
                  : (muted ? "Unmute " : "Mute ") + label
              }
              title={muted ? "Unmute" : "Mute"}
              onClick={() =>
                send({ op: "mute", trackId: track.id, muted: !muted })
              }
            >
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
          }
        >
          <Slider
            hideLabel
            look="mix"
            off={muted}
            label={label + " level"}
            value={copies.map((v) => 100 * v.level)}
            commit={(v) =>
              send({ op: "level", trackId: track.id, value: v / 100 })
            }
          />
        </Cell>
      );
    });
}

/** Volumes for the playing scene: a cell per audio group, scene controls below. */
export function SceneMix({
  live,
  compact,
  switching,
}: {
  live: SceneTarget;
  compact?: boolean;
  switching?: boolean;
}) {
  const { state, mixes, send, playback } = live;
  // A still keeps the same footprint as a playing scene. The transport
  // reserves room for Pause, Resume audio and a full-height range target.
  const transport = "[--transport:73px] @min-[31rem]/mix:[--transport:41px]";
  if (!state) {
    return (
      <div className="@container/mix min-w-0 shrink-0 rounded-[9px] border border-ink-800">
        <div
          className={
            transport +
            " flex flex-col items-center justify-center gap-1 px-3 text-center text-xs text-ink-300 " +
            (compact ? "h-(--transport)" : "h-[calc(7rem+var(--transport))]")
          }
        >
          {!compact && (
            <VolumeX aria-hidden size={18} className="mb-1 text-ink-400" />
          )}
          <p>This scene has no audio or video to mix.</p>
          {!compact && playback.hasSpeakers && (
            <p className="text-ink-400">
              You can still adjust each screen’s speaker settings.
            </p>
          )}
        </div>
      </div>
    );
  }
  const { stopped, paused, speakers, interrupted, video } = state;
  const resume = video && stopped && !interrupted;
  return (
    <fieldset
      aria-label="Scene volumes"
      className="@container/mix min-w-0 flex-none overflow-hidden rounded-[9px] border border-ink-700 bg-ink-900"
      disabled={switching || playback.blocked || playback.sending}
    >
      {!compact && (
        // Leave room for a native scrollbar without moving the preview
        // or scene controls when another channel appears.
        <fieldset
          disabled={interrupted}
          className="min-w-0 [&[disabled]]:opacity-50"
        >
          {/* Contain the sliders' absolutely positioned screen reader labels too. */}
          <div className="scene-groups peer relative flex h-28 snap-x snap-mandatory overflow-x-auto overflow-y-hidden overscroll-x-contain empty:hidden">
            {sharedGroups(mixes).map(({ group, copies }) => (
              <GroupCell
                key={group.id}
                live={live}
                group={group}
                copies={copies}
                disabled={paused || stopped}
              />
            ))}
            <SoundtrackCells live={live} />
          </div>
          <p className="hidden h-28 items-center justify-center text-xs text-ink-400 peer-empty:flex">
            No shared audio channels.
          </p>
        </fieldset>
      )}
      <div
        className={
          transport +
          " flex h-(--transport) flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-ink-800 px-3.5 py-1.5"
        }
      >
        {interrupted ? (
          <button
            type="button"
            className={
              toolButton +
              " w-32 justify-center enabled:border-amber-400/50 enabled:text-amber-200"
            }
            title="Playback interrupted"
            aria-description="Playback interrupted"
            onClick={() => send({ op: "retry" })}
          >
            <TriangleAlert size={14} />
            Retry playback
          </button>
        ) : (
          <button
            type="button"
            className={
              toolButton +
              " w-32 justify-center" +
              (resume ? " @max-[18rem]/mix:w-9" : "")
            }
            title={paused ? "Play scene" : "Pause scene"}
            onClick={() => send({ op: paused ? "play" : "pause" })}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            <span className={resume ? "@max-[18rem]/mix:sr-only" : undefined}>
              {paused ? "Play scene" : "Pause scene"}
            </span>
          </button>
        )}
        {resume && (
          <button
            type="button"
            className={toolButton + " w-28 justify-center text-ember-300"}
            onClick={() => send({ op: "resumeAudio" })}
          >
            Resume audio
          </button>
        )}
        {speakers.length > 0 && (
          <fieldset
            disabled={interrupted}
            className="flex min-w-0 flex-1 items-center gap-2.5 @max-[31rem]/mix:basis-full [&[disabled]]:opacity-50"
          >
            <span
              role="status"
              className={
                "shrink-0 text-xs " +
                (resume ? "text-amber-200" : "text-ink-200")
              }
            >
              {resume
                ? speakers.every((mix) => mix.stopped)
                  ? "Audio stopped"
                  : "Some audio off"
                : "Live volume"}
            </span>
            <Slider
              hideLabel
              look="mix"
              label="Live volume"
              value={speakers.map((m) => 100 * m.master)}
              commit={(v) => send({ op: "level", value: v / 100 })}
            />
          </fieldset>
        )}
      </div>
    </fieldset>
  );
}

/** Every cue of the playing scene, numbered for Alt+1 to 9. */
export function CueList({
  live,
  switching,
}: {
  live: SceneTarget;
  switching: boolean;
}) {
  const { state, mixes, send, playback } = live;
  const id = useId();
  if (!state?.cues.length) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="flex items-baseline gap-2">
        <span className="font-semibold text-ink-100">Sounds</span>
        <span className="text-xs text-ink-300">Alt+1 to 9</span>
      </h3>
      <fieldset
        className="flex min-w-0 flex-col gap-2"
        disabled={switching || playback.blocked || playback.sending}
      >
        {state.cues.map((t, i) => {
          const label = channelLabel(mixes[0]!, t);
          const active = cueActive(mixes, t);
          const disabled = state.cueDisabled(t.kind);
          return (
            <div
              key={t.id}
              className={
                "relative flex min-h-10 min-w-0 items-center rounded-[9px] border bg-ink-850 " +
                (active ? "border-ember-400" : "border-ink-600")
              }
            >
              <button
                type="button"
                disabled={disabled}
                className="flex min-h-10 min-w-0 flex-1 items-center self-stretch rounded-[9px] pr-10 pl-3 text-left hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-40"
                onClick={() => send({ op: "trigger", trackId: t.id })}
              >
                <span className="min-w-0 truncate" title={label}>
                  {label}
                </span>
                {!active && i < 9 && (
                  <kbd className="absolute right-0 w-10 text-center font-sans text-xs tabular-nums text-ink-300">
                    <span className="sr-only">Alt+</span>
                    {i + 1}
                  </kbd>
                )}
              </button>
              {active && (
                <button
                  type="button"
                  className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-lg text-ember-300 hover:bg-ember-500/15"
                  aria-label={"Stop " + label}
                  title="Stop"
                  onClick={() => send({ op: "stopCue", trackId: t.id })}
                >
                  <Square size={12} fill="currentColor" />
                </button>
              )}
            </div>
          );
        })}
      </fieldset>
    </section>
  );
}

const tones = {
  playing: "bg-emerald-300",
  waiting: "bg-amber-300",
  error: "bg-red-400",
  idle: "bg-ink-500",
};

function audioState(
  s: ScreenSummary,
): [keyof typeof tones, string] | undefined {
  const p = s.playback;
  if (s.playbackError) return ["error", "Playback error"];
  if (p?.status === "blocked") return ["error", "Sound blocked"];
  if (p?.interrupted) return ["error", "Interrupted"];
  if (!p) return;
  if (!p.hasAudio) return ["idle", "No audio"];
  if (p.stopped) return ["idle", "Audio stopped"];
  if (p.status === "buffering") return ["waiting", "Audio buffering"];
  if (s.calibration?.muted) return ["idle", "Speaker muted"];
  return p.paused ? ["idle", "Audio paused"] : ["playing", "Audio playing"];
}

// A playing soundtrack says nothing about the receipt for the latest frame.
function pictureState(s: ScreenSummary): [keyof typeof tones, string] {
  if (s.failed) return ["error", "Picture unconfirmed"];
  if (s.display === "sending") return ["waiting", "Picture sending"];
  if (s.display === "showing") return ["playing", "On screen"];
  if (
    s.display === "clearing" ||
    s.display === "expired" ||
    s.display === "offline"
  )
    return ["error", displayLabel(s)];
  return ["idle", displayLabel(s)];
}

function screenWarning(s: ScreenSummary) {
  return [
    s.playbackError,
    s.playback?.status === "blocked" && "Choose Enable sound on this screen.",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Keep the speaker controls usable while the screen reports a problem. */
export function ScreenWarning({ screen }: { screen: ScreenSummary }) {
  const [dismissed, dismiss] = useState("");
  const warning = screenWarning(screen);
  if (dismissed && dismissed !== warning) dismiss("");
  if (!warning || dismissed === warning) return null;
  return (
    <SceneAlert
      inline
      tone="warning"
      message={"Screen " + screen.target + " · " + warning}
      dismissLabel={"Dismiss warning for Screen " + screen.target}
      dismiss={() => dismiss(warning)}
    />
  );
}

function ScreenRow({
  playback,
  screen: s,
  showScene,
}: {
  playback: PlaybackSession;
  screen: ScreenSummary;
  showScene: boolean;
}) {
  const [more, setMore] = useState(false);
  const { controller, status, blocked, sending, send } = playback;
  const [tone, picture] = pictureState(s);
  const audio = audioState(s);
  const mix = s.mediaCapabilities?.audio ? s.calibration : undefined;
  const name = "Screen " + s.target;
  const toScreen = (control: PlaybackControl) => send(control, [s]);
  const sceneName =
    showScene && (s.playback?.name || (s.presentationId && s.title));
  return (
    <li className="grid min-w-0 grid-cols-[minmax(0,1fr)_28px_minmax(3rem,4.5rem)_2rem_28px] items-center gap-x-1.5 text-xs">
      <span
        className={
          "flex h-7 min-w-0 items-center gap-1.5 font-medium text-ink-100" +
          (mix ? "" : " col-span-4")
        }
      >
        <span
          aria-hidden
          className={"size-2 shrink-0 rounded-full " + tones[tone]}
        />
        {name}
      </span>
      {mix && (
        <fieldset className="contents" disabled={blocked || sending}>
          <button
            type="button"
            className={
              "inline-flex size-7 items-center justify-center rounded hover:text-ink-100 disabled:opacity-40 " +
              (mix.muted ? "text-red-300" : "text-ink-200")
            }
            aria-label={(mix.muted ? "Unmute " : "Mute ") + name}
            title={mix.muted ? "Unmute this speaker" : "Mute this speaker"}
            onClick={() => toScreen({ op: "calibrate", muted: !mix.muted })}
          >
            {mix.muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
          <Slider
            contents
            hideLabel
            look="small"
            off={mix.muted}
            label={name + " speaker level"}
            value={100 * mix.volume}
            commit={(v) => toScreen({ op: "calibrate", value: v / 100 })}
          />
        </fieldset>
      )}
      <button
        type="button"
        className={rowIcon}
        aria-expanded={more}
        aria-label={"More for " + name}
        title={more ? "Collapse" : "More"}
        onClick={() => setMore(!more)}
      >
        {more ? <ChevronUp size={16} /> : <Ellipsis size={16} />}
      </button>
      <div
        className="col-span-full flex min-h-5 flex-wrap items-baseline gap-x-2 text-ink-300"
        role="status"
        aria-label={name + " status"}
      >
        <span
          className={
            tone === "waiting"
              ? "text-amber-200"
              : tone === "error"
                ? "text-red-300"
                : ""
          }
        >
          {picture}
        </span>
        {audio && (
          <span className={audio[0] === "error" ? "text-red-300" : ""}>
            · {audio[1]}
          </span>
        )}
        {sceneName && (
          <span
            className="min-w-0 flex-1 truncate text-right"
            title={sceneName}
          >
            {sceneName}
          </span>
        )}
      </div>
      {more && status && (
        <div className="col-span-full mt-1 grid grid-cols-subgrid items-center gap-y-1 text-xs">
          <div className="flex items-center gap-1">
            <button
              type="button"
              className={screenAction}
              aria-label={"Blank " + name}
              title={"Blank " + name}
              onClick={() => void controller.blank(status, s.target)}
            >
              <MonitorOff size={14} />
              <span className="@max-[21rem]/now:hidden">Blank</span>
            </button>
          </div>
          {mix && (
            <fieldset
              className="contents whitespace-nowrap text-ink-300 [&_output]:justify-self-start"
              disabled={blocked || sending}
            >
              <span aria-hidden className="justify-self-end">
                Delay
              </span>
              <Slider
                contents
                hideLabel
                look="small"
                label={name + " speaker delay"}
                value={mix.delayMs}
                max={2000}
                unit=" ms"
                commit={(delayMs) => toScreen({ op: "calibrate", delayMs })}
              />
            </fieldset>
          )}
        </div>
      )}
    </li>
  );
}

/** Every paired screen: status, speaker mute and level, and more. */
export function ScreenList({ playback }: { playback: PlaybackSession }) {
  const id = useId();
  const silent = playback.screens.filter(
    (s) => s.playback && s.mediaCapabilities?.audio && s.calibration?.muted,
  );
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-1.5">
      <h3 id={id} className="font-semibold text-ink-100">
        Screens
      </h3>
      {playback.screens.length ? (
        <ul className="flex flex-col gap-1.5">
          {playback.screens.map((s) => (
            <ScreenRow
              key={[playback.status?.epoch, s.target, s.pairingRevision].join(
                "-",
              )}
              playback={playback}
              screen={s}
              showScene={playback.scenes.length > 1}
            />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-ink-300">No paired screens.</p>
      )}
      <p role="status" className="sr-only">
        {silent.length > 0 && (
          <>
            {silent.length > 1 ? "Screens " : "Screen "}
            {listed(silent.map((s) => String(s.target)))}{" "}
            {silent.length > 1 ? "are" : "is"} playing the scene silently
          </>
        )}
      </p>
    </section>
  );
}
