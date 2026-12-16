import {
  ChevronUp,
  Ellipsis,
  MonitorOff,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { channelLabel } from "@/features/scenes/channel-label";
import type {
  PlaybackControl,
  PlaybackGroup,
  ScreenSummary,
} from "@/lib/types";
import { cueActive, sharedGroups, trackMute } from "./playback-mix";
import { Slider } from "./PlaybackSlider";
import { playlistQueue } from "./playlist-queue";
import { displayLabel, pendingCue } from "./screen-status";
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
  "inline-flex size-[22px] shrink-0 items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40";

const screenAction =
  "-ml-1.5 inline-flex h-6 items-center justify-self-start gap-1.5 whitespace-nowrap rounded-md px-1.5 text-ink-200 hover:bg-ink-800 hover:text-ink-100 disabled:cursor-not-allowed disabled:opacity-40";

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
      // Hairlines between cells, however they wrap; the block clips the edges.
      className="flex min-w-0 flex-col bg-ink-900 px-3 py-3.5 @min-[62rem]/now:px-3.5 shadow-[-1px_0_0_var(--color-ink-800),0_-1px_0_var(--color-ink-800)]"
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
      <div className="mt-3 flex h-[18px] items-center">{children}</div>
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
  } else detail = group.duckMusic ? "Lowers the music" : "One-shots";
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

/** One cell per channel for a scene saved before audio groups. */
function ChannelCells({ live }: { live: SceneTarget }) {
  const { mixes, send, state } = live;
  return state!.channels.map(({ track, label, copies }) => {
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
              : track.kind[0]!.toUpperCase() + track.kind.slice(1)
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
}: {
  live: SceneTarget;
  compact?: boolean;
}) {
  const { state, mixes, send, playback } = live;
  if (!state) return null;
  const { grouped, stopped, paused, speakers } = state;
  return (
    <fieldset
      aria-label="Scene volumes"
      className="min-w-0 flex-none overflow-hidden rounded-[9px] border border-ink-700 bg-ink-900"
      disabled={playback.blocked || playback.sending}
    >
      {state.interrupted ? (
        <div className="flex min-h-10 flex-wrap items-center gap-2.5 px-3.5 py-1.5">
          <span className="text-amber-200">Playback interrupted.</span>
          <button
            type="button"
            className={toolButton}
            onClick={() => send({ op: "retry" })}
          >
            Retry playback
          </button>
        </div>
      ) : (
        <>
          {!compact && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] overflow-hidden">
              {grouped ? (
                sharedGroups(mixes).map(({ group, copies }) => (
                  <GroupCell
                    key={group.id}
                    live={live}
                    group={group}
                    copies={copies}
                    disabled={paused || stopped}
                  />
                ))
              ) : (
                <ChannelCells live={live} />
              )}
            </div>
          )}
          <div className="flex min-h-10 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-ink-800 px-3.5 py-1.5">
            <button
              type="button"
              className={toolButton + " min-w-28 justify-center"}
              onClick={() => send({ op: paused ? "play" : "pause" })}
            >
              {paused ? <Play size={14} /> : <Pause size={14} />}
              {paused ? "Play scene" : "Pause scene"}
            </button>
            {speakers.length > 0 && (
              <div className="flex min-w-48 flex-1 items-center gap-2.5">
                <span className="ml-1 shrink-0 text-ink-200" aria-hidden>
                  Live volume
                </span>
                <Slider
                  hideLabel
                  look="mix"
                  label="Live volume"
                  value={speakers.map((m) => 100 * m.master)}
                  commit={(v) => send({ op: "level", value: v / 100 })}
                />
              </div>
            )}
          </div>
        </>
      )}
    </fieldset>
  );
}

/** Every cue of the playing scene, numbered for Alt+1 to 9. */
export function CueList({ live }: { live: SceneTarget }) {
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
        disabled={playback.blocked || playback.sending}
      >
        {state.cues.map((t, i) => {
          const label = channelLabel(mixes[0]!, t);
          const active = cueActive(mixes, t);
          const disabled = t.groupId
            ? state.paused || state.stopped || state.interrupted
            : state.cueDisabled(t.kind);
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

function screenState(s: ScreenSummary): [keyof typeof tones, string] {
  const p = s.playback;
  if (s.playbackError) return ["error", "Playback error"];
  if (p?.status === "blocked") return ["error", "Sound blocked"];
  if (p?.interrupted) return ["error", "Interrupted"];
  const pending = pendingCue(s);
  if (pending) return ["waiting", pending];
  if (p?.status === "buffering") return ["waiting", "Buffering"];
  if (p?.stopped && p.hasAudio !== false) return ["idle", "Audio stopped"];
  if (p) return p.paused ? ["idle", "Paused"] : ["playing", "Playing"];
  if (s.display === "showing") return ["playing", "Showing"];
  if (s.display === "clearing" || s.display === "expired")
    return ["error", displayLabel(s)];
  return [s.display === "sending" ? "waiting" : "idle", displayLabel(s)];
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
  const [tone, label] = screenState(s);
  const mix = s.mediaCapabilities?.audio ? s.calibration : undefined;
  const name = "Screen " + s.target;
  const toScreen = (control: PlaybackControl) => void send(control, [s]);
  const warnings = [
    s.playbackError,
    s.playback?.status === "blocked" && "Choose Enable sound on this screen.",
  ].filter(Boolean);
  const sceneName =
    !s.pendingPlayback && (s.playback?.name || (s.presentationId && s.title));
  const text = label + (showScene && sceneName ? " · " + sceneName : "");
  return (
    <li className="grid grid-cols-[8px_minmax(0,1fr)_20px_4rem_2rem_22px] items-center gap-x-2">
      <span aria-hidden className={"size-2 rounded-full " + tones[tone]} />
      <span
        className={
          "flex min-w-0 items-baseline gap-1 whitespace-nowrap" +
          (mix ? "" : " col-span-4")
        }
        title={name + " · " + text}
      >
        <span className="shrink-0">{name}</span>
        <span className="truncate text-xs text-ink-300 @max-[19rem]/now:sr-only">
          · {text}
        </span>
      </span>
      {mix && (
        <fieldset className="contents" disabled={blocked || sending}>
          <button
            type="button"
            className={
              "inline-flex size-5 items-center justify-center rounded hover:text-ink-100 disabled:opacity-40 " +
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
      {warnings.map((text) => (
        <p
          key={String(text)}
          className="col-start-2 col-end-[-1] break-words text-xs text-amber-200"
        >
          {text}
        </p>
      ))}
      {more && status && (
        <div className="col-start-2 col-end-[-1] mt-1 grid grid-cols-subgrid items-center gap-y-1 text-xs">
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
            {s.pendingPlayback && (
              <button
                type="button"
                className={rowIcon + " text-amber-200"}
                aria-label={"Cancel switch on " + name}
                title={"Cancel switch to " + s.pendingPlayback.name}
                disabled={blocked || sending}
                onClick={() =>
                  toScreen({ op: "cancel", id: s.pendingPlayback!.id })
                }
              >
                <X size={14} />
              </button>
            )}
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
    <section aria-labelledby={id} className="flex flex-col gap-2.5">
      <h3 id={id} className="font-semibold text-ink-100">
        Screens
      </h3>
      {playback.screens.length ? (
        <ul className="flex flex-col gap-2.5">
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
