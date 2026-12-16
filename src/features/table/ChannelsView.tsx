import { ArrowLeft, Ellipsis, Pause, Play } from "lucide-react";
import { useState, type Ref } from "react";
import { channelLabel } from "@/features/scenes/channel-label";
import type { Playback, PlaybackControl, PlaybackGroup } from "@/lib/types";
import { mixState, sharedGroups, type PlaybackTrack } from "./playback-mix";
import { Slider } from "./PlaybackSlider";
import { playlistQueue } from "./playlist-queue";
import { squareButton, toolButton } from "./NowPlayingParts";
import { playlistPosition } from "./screen-playback";
import type { SceneTarget } from "./use-scene-target";

type Send = (control: PlaybackControl) => void;
type Channel = ReturnType<typeof mixState>["channels"][number];

const modes = { playlist: "Playlist", together: "Together", cues: "Cues" };

// A dashed outline marks a mixed toggle without shifting the level slider.
const toggleButton =
  toolButton +
  " aria-[pressed=mixed]:border-dashed aria-[pressed=mixed]:border-amber-300 aria-[pressed=mixed]:text-amber-300";

function Flag({
  label,
  values,
  onClick,
}: {
  label: string;
  values: boolean[];
  onClick: (on: boolean) => void;
}) {
  const active = values.every(Boolean);
  const mixed = !active && values.some(Boolean);
  return (
    <button
      type="button"
      className={toggleButton + " px-2"}
      aria-pressed={mixed ? "mixed" : active}
      title={
        mixed
          ? "Mixed across screens. Click to enable for all selected screens."
          : undefined
      }
      onClick={() => onClick(!active)}
    >
      {label}
    </button>
  );
}

/** Jump to a track. A film's own playlist moves with Seek instead. */
function TrackPicker({
  mixes,
  send,
  group,
  label,
  disabled,
}: {
  mixes: Playback[];
  send: Send;
  group?: PlaybackGroup;
  /** A visible name, for a picker outside a group heading. */
  label?: string;
  disabled?: boolean;
}) {
  const playlist = playlistQueue(mixes, send, group);
  if (!playlist) return null;
  if (playlist.mixed) {
    const hint = "Choose one screen to see its playlist.";
    return (
      <p
        className={
          "h-7 min-w-0 content-center truncate text-xs text-ink-300" +
          (group ? " max-w-72 flex-1" : "")
        }
        title={hint}
      >
        {hint}
      </p>
    );
  }
  const { queue, current, film, status, jump } = playlist;
  const picker = (
    <select
      className="h-7 min-w-0 max-w-72 flex-1 truncate rounded-[7px] border border-ink-700 bg-ink-950 px-2 text-xs text-ink-100 disabled:opacity-40"
      aria-label={group ? group.name + " playlist track" : "Playlist track"}
      title={
        film
          ? "Use Seek to move the video and playlist together"
          : "Jump to a track"
      }
      value={current ?? ""}
      disabled={film || disabled}
      onChange={(e) => jump(queue.find((t) => t.id === e.target.value))}
    >
      {!current && (
        <option value="" disabled>
          {status}
        </option>
      )}
      {queue.map((track, i) => (
        <option key={track.id} value={track.id}>
          {i + 1} of {queue.length} · {track.name}
          {track.muted ? " · muted" : ""}
        </option>
      ))}
    </select>
  );
  return label ? (
    <div className="flex min-w-0 items-center gap-2 text-xs text-ink-300">
      {label}
      {picker}
    </div>
  ) : (
    picker
  );
}

/** One channel: name, mute, solo and level; pan and fades on request. */
function ChannelRow({
  channel: { track: t, copies, label },
  name,
  send,
}: {
  channel: Channel;
  name: string;
  send: Send;
}) {
  const [more, setMore] = useState(false);
  return (
    <li
      role="group"
      aria-label={label}
      // Narrow lists put the name on its own line above the controls.
      className="grid min-h-9 grid-cols-[auto_auto_minmax(3rem,1fr)_2.75rem_22px] items-center gap-x-2 gap-y-1 border-t border-ink-800 py-1 first:border-t-0 @max-[18rem]/channels:gap-x-1 @min-[30rem]/channels:grid-cols-[minmax(0,1fr)_auto_auto_minmax(4rem,9rem)_2.75rem_22px]"
    >
      <span
        className="col-span-full truncate @min-[30rem]/channels:col-span-1"
        title={name}
      >
        {name}
      </span>
      <Flag
        label="Mute"
        values={copies.map((v) => v.muted)}
        onClick={(muted) => send({ op: "mute", trackId: t.id, muted })}
      />
      <Flag
        label="Solo"
        values={copies.map((v) => v.solo)}
        onClick={(muted) => send({ op: "solo", trackId: t.id, muted })}
      />
      <Slider
        contents
        hideLabel
        look="mix"
        off={copies.every((v) => v.muted)}
        label="Level"
        value={copies.map((v) => 100 * v.level)}
        commit={(v) => send({ op: "level", trackId: t.id, value: v / 100 })}
      />
      <button
        type="button"
        className="inline-flex size-[22px] items-center justify-center rounded-md text-ink-300 hover:bg-ink-800 hover:text-ink-100"
        aria-expanded={more}
        aria-label={"Pan and fades for " + label}
        title="Pan and fades"
        onClick={() => setMore(!more)}
      >
        <Ellipsis size={16} />
      </button>
      {more && (
        <div className="col-span-full mb-1 mt-1 grid gap-2 rounded-md border border-ink-800 bg-ink-900 p-2 @min-[32rem]/channels:grid-cols-[0.8fr_1fr_1fr]">
          <Slider
            look="small"
            label="Pan"
            min={-100}
            value={copies.map((v) => 100 * v.pan)}
            commit={(v) => send({ op: "pan", trackId: t.id, value: v / 100 })}
          />
          <Slider
            look="small"
            label="Fade in"
            value={copies.map((v) => v.fadeInMs)}
            max={60000}
            unit=" ms"
            commit={(value) => send({ op: "fadeIn", trackId: t.id, value })}
          />
          <Slider
            look="small"
            label="Fade out"
            value={copies.map((v) => v.fadeOutMs)}
            max={60000}
            unit=" ms"
            commit={(value) => send({ op: "fadeOut", trackId: t.id, value })}
          />
        </div>
      )}
    </li>
  );
}

function Channels({
  channels,
  mix,
  send,
}: {
  channels: Channel[];
  mix: Playback;
  send: Send;
}) {
  if (!channels.length) return null;
  return (
    <ul className="tabular-nums">
      {channels.map((c) => (
        <ChannelRow
          key={c.track.id}
          channel={c}
          name={channelLabel(mix, c.track)}
          send={send}
        />
      ))}
    </ul>
  );
}

/**
 * What the scene view leaves out: one screen at a time, every channel,
 * restart, seek and take over. The scene view keeps the everyday controls.
 */
export function ChannelsView({
  live,
  back,
  backRef,
}: {
  live: SceneTarget;
  back: () => void;
  backRef: Ref<HTMLButtonElement>;
}) {
  const { target, playback } = live;
  const choices = target
    ? [
        { key: "all", label: "All screens", group: target.group },
        ...(target.group.length > 1
          ? target.group.map((s) => ({
              key: "screen-" + s.target,
              label: "Screen " + s.target,
              group: [s],
            }))
          : []),
      ]
    : [];
  const [selected, select] = useState("all");
  const choice = choices.find((c) => c.key === selected);
  const single = !!choice && choice.key !== "all";
  const mixes = choice?.group.map((s) => s.playback!) ?? [];
  const send: Send = (control) => {
    if (choice) void playback.send(control, choice.group);
  };
  const state = mixes.length ? mixState(mixes) : undefined;
  return (
    <section
      aria-label="All channels"
      className="@container/channels flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-h-7 items-center gap-3">
        <button
          ref={backRef}
          type="button"
          className={toolButton}
          onClick={back}
        >
          <ArrowLeft size={14} />
          Back to scene
        </button>
        <h3 className="font-serif text-lg font-bold text-ink-100 @max-[17rem]/channels:text-sm">
          All channels
        </h3>
      </div>
      {!target || !state ? (
        <p className="text-ink-300">
          {playback.playing.length
            ? "Choose a playing scene to see its channels."
            : "No scene media playing."}
        </p>
      ) : (
        <ChannelsBody
          state={state}
          mixes={mixes}
          send={send}
          single={single}
          listed={live.state?.cues.map((t) => t.id) ?? []}
          disabled={playback.blocked || playback.sending}
          picker={
            choices.length > 1 && (
              <label className="flex min-w-0 items-center gap-2 text-ink-300">
                Adjust
                <select
                  aria-label="Playback group or screen"
                  className="h-7 min-w-0 rounded-[7px] border border-ink-700 bg-ink-950 px-2 text-ink-100"
                  value={choice?.key ?? ""}
                  disabled={playback.blocked || playback.sending}
                  onChange={(e) => {
                    playback.setError("");
                    select(e.target.value);
                  }}
                >
                  {choices.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )
          }
        />
      )}
    </section>
  );
}

function ChannelsBody({
  state,
  mixes,
  send,
  single,
  listed,
  disabled,
  picker,
}: {
  state: ReturnType<typeof mixState>;
  mixes: Playback[];
  send: Send;
  single: boolean;
  /** Cues already in the Cues list, for every screen playing the scene. */
  listed: string[];
  disabled: boolean;
  picker: React.ReactNode;
}) {
  const {
    mix,
    speakers,
    video,
    channels,
    grouped,
    interrupted,
    stopped,
    paused,
    cues,
    cueDisabled,
  } = state;
  // A cue routed to fewer screens is missing from the Cues list.
  const extra = single ? cues.filter((t) => !listed.includes(t.id)) : [];
  const music = speakers.filter((m) =>
    m.tracks.some((t) => t.lowerDuringCues ?? t.kind === "music"),
  );
  const total = Math.min(...mixes.map((m) => m.seekMaxMs));
  // A group fader adds nothing for a single channel. Keep a previously
  // adjusted group reachable if a routing change leaves only one channel.
  const kinds = [...new Set(channels.map(({ track }) => track.kind))].filter(
    (kind) =>
      channels.filter(({ track }) => track.kind === kind).length > 1 ||
      mixes.some((m) => (m.groups[kind] ?? 1) !== 1),
  );
  const groups = grouped ? sharedGroups(mixes) : [];
  const inGroup = (t: PlaybackTrack) =>
    groups.some((g) => g.group.id === t.groupId);
  const loose = channels.filter((c) => !inGroup(c.track));
  const duck = music.map((m) => m.duck);
  const ducked = duck.every(Boolean);
  const canStop = speakers.some((m) => !m.stopped);
  // Only a film with some speakers stopped needs both actions. Share one
  // space even then so resolving the difference doesn't rewrap the toolbar.
  const resume = video && stopped;
  const mixedAudio = resume && canStop;
  const audioButton =
    toolButton + " justify-center" + (mixedAudio ? " px-0 text-xs" : "");
  return (
    <fieldset className="flex min-w-0 flex-col gap-3" disabled={disabled}>
      <div className="flex flex-wrap items-center gap-1.5">
        {picker}
        {interrupted ? (
          <button
            type="button"
            className={toolButton}
            onClick={() => send({ op: "retry" })}
          >
            Retry playback
          </button>
        ) : (
          <>
            {single && (
              <button
                type="button"
                className={toolButton + " min-w-16 justify-center"}
                onClick={() => send({ op: paused ? "play" : "pause" })}
              >
                {paused ? "Play" : "Pause"}
              </button>
            )}
            <button
              type="button"
              className={toolButton}
              onClick={() => send({ op: "restart" })}
            >
              Restart
            </button>
            {!!speakers.length && (
              <div className="grid w-28 shrink-0 auto-cols-fr grid-flow-col gap-1">
                {(!resume || canStop) && (
                  <button
                    type="button"
                    className={audioButton}
                    aria-label="Stop audio"
                    title="Stop audio"
                    disabled={!canStop}
                    onClick={() => send({ op: "stop" })}
                  >
                    {mixedAudio ? "Stop" : "Stop audio"}
                  </button>
                )}
                {resume && (
                  <button
                    type="button"
                    className={audioButton}
                    aria-label="Resume audio"
                    title="Resume audio"
                    onClick={() => send({ op: "resumeAudio" })}
                  >
                    {mixedAudio ? "Resume" : "Resume audio"}
                  </button>
                )}
              </div>
            )}
            {music.length > 0 && (
              <button
                type="button"
                className={toggleButton}
                aria-pressed={!ducked && duck.some(Boolean) ? "mixed" : ducked}
                title="Lower the music for speech"
                onClick={() => send({ op: "duck", muted: !ducked })}
              >
                Lower music
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className={toolButton}
          aria-label="Take over playback"
          title="Take over playback from another GM"
          onClick={() => send({ op: "takeover" })}
        >
          Take over
        </button>
      </div>
      {!interrupted && (
        <>
          {single && speakers.length > 0 && (
            <Slider
              look="mix"
              label="Live volume"
              value={speakers.map((m) => 100 * m.master)}
              commit={(v) => send({ op: "level", value: v / 100 })}
            />
          )}
          {(!grouped || video) && (
            <Slider
              look="mix"
              label={grouped ? "Seek entire scene" : "Seek"}
              value={(video ? mix.positionMs : playlistPosition(mix)) / 1000}
              max={total / 1000}
              step={0.01}
              unit=" s"
              commit={(s) => send({ op: "seek", value: Math.round(s * 1000) })}
            />
          )}
          {extra.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-300">
              Cues on this screen
              {extra.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={toolButton}
                  disabled={t.groupId ? paused || stopped : cueDisabled(t.kind)}
                  onClick={() => send({ op: "trigger", trackId: t.id })}
                >
                  {channelLabel(mix, t)}
                </button>
              ))}
            </div>
          )}
          {!grouped && (
            <TrackPicker
              mixes={mixes}
              send={send}
              label="Playlist"
              disabled={stopped}
            />
          )}
          {!!speakers.length &&
            speakers.some(
              (m) =>
                m.tracks.filter((t) => t.hasAudio !== false).length !==
                channels.length,
            ) && (
              <p className="text-xs text-ink-300">
                Choose one screen to adjust tracks routed to fewer screens.
              </p>
            )}
          <div className="flex flex-col gap-3">
            {groups.map(({ group, copies }) => {
              const rows = channels.filter((c) => c.track.groupId === group.id);
              const groupPaused = copies.every((g) => g.paused);
              return (
                <section key={group.id} aria-label={group.name}>
                  <h4 className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 border-b border-ink-800 pb-1 text-xs text-ink-300">
                    <span>
                      <strong className="font-semibold text-ink-100">
                        {group.name}
                      </strong>{" "}
                      · {modes[group.mode]}
                    </span>
                    {group.mode === "playlist" && (
                      <TrackPicker mixes={mixes} send={send} group={group} />
                    )}
                    {single && (
                      <span className="ml-auto flex min-w-40 items-center gap-2">
                        {group.mode !== "cues" && (
                          <button
                            type="button"
                            className={squareButton}
                            disabled={paused || stopped}
                            aria-label={
                              (groupPaused ? "Resume " : "Pause ") + group.name
                            }
                            onClick={() =>
                              send({
                                op: "groupPause",
                                trackId: group.id,
                                muted: !groupPaused,
                              })
                            }
                          >
                            {groupPaused ? (
                              <Play size={14} />
                            ) : (
                              <Pause size={14} />
                            )}
                          </button>
                        )}
                        <Slider
                          hideLabel
                          look="small"
                          label={group.name + " volume"}
                          value={copies.map((g) => 100 * g.level)}
                          commit={(v) =>
                            send({
                              op: "group",
                              trackId: group.id,
                              value: v / 100,
                            })
                          }
                        />
                      </span>
                    )}
                  </h4>
                  {rows.length ? (
                    <Channels channels={rows} mix={mix} send={send} />
                  ) : (
                    <p className="py-2 text-xs text-ink-400">
                      No channels with sound on every selected screen.
                    </p>
                  )}
                </section>
              );
            })}
            {loose.length > 0 && (
              <section aria-label={grouped ? "Other channels" : "Channels"}>
                {grouped && (
                  <h4 className="border-b border-ink-800 pb-1 text-xs font-semibold text-ink-100">
                    Other channels
                  </h4>
                )}
                <Channels channels={loose} mix={mix} send={send} />
              </section>
            )}
          </div>
          {!grouped && kinds.length > 0 && (
            <details className="space-y-2">
              <summary className="cursor-pointer text-xs text-ink-300">
                Group levels
              </summary>
              <div className="grid gap-3 @min-[26rem]/channels:grid-cols-2">
                {kinds.map((kind) => (
                  <Slider
                    key={kind}
                    look="small"
                    label={kind + " group"}
                    value={mixes.map((m) => (m.groups[kind] ?? 1) * 100)}
                    commit={(v) =>
                      send({ op: "group", trackId: kind, value: v / 100 })
                    }
                  />
                ))}
              </div>
            </details>
          )}
          <p className="text-xs text-ink-400">
            Changes apply to this playback. Set saved levels in Scenes → Audio.
          </p>
        </>
      )}
    </fieldset>
  );
}
