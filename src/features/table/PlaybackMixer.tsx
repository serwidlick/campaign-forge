import { ListMusic, Minus, Repeat2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/Button";
import { channelLabel } from "@/features/scenes/channel-label";
import type { Playback, PlaybackControl } from "@/lib/types";

type Send = (control: PlaybackControl) => void;

function playlistPosition(mix: Playback) {
  const duration = mix.playlistDurationMs;
  return mix.repeatPlaylist && duration
    ? mix.positionMs % duration
    : mix.positionMs;
}

/** Only jump when every destination has the same playlist. Seeking a
 * scene also moves its films, so keep video playlists read-only here. */
function PlaylistTransport({ mixes, send }: { mixes: Playback[]; send: Send }) {
  const mix = mixes[0]!;
  const queues = mixes.map((m) =>
    m.tracks.filter((t) => t.playlistStartMs != null),
  );
  if (!queues.some((queue) => queue.length)) return null;
  const queue = queues[0]!;
  const current = queues.map((entries, i) => {
    const position = playlistPosition(mixes[i]!);
    return entries.find(
      (track) =>
        position >= track.playlistStartMs! &&
        position < track.playlistStartMs! + track.durationMs,
    )?.id;
  });
  if (
    queues.some(
      (entries, i) =>
        current[i] !== current[0] ||
        entries.length !== queue.length ||
        entries.some((track, n) => track.id !== queue[n]?.id),
    )
  )
    return (
      <p className="text-xs text-ink-300">
        Select one screen to see its playlist.
      </p>
    );
  const film = mixes.some((m) => m.tracks.some((t) => t.kind === "video"));
  const position = playlistPosition(mix);
  const next =
    queue.find((t) => t.playlistStartMs! > position) ??
    (mix.repeatPlaylist ? queue[0] : undefined);
  const status = next ? "Up next · " + next.name : "Playlist finished";
  return (
    <label className="flex min-w-0 items-center gap-2 text-xs text-ink-300">
      {mix.repeatPlaylist ? (
        <Repeat2 size={15} aria-label="Repeat" />
      ) : (
        <ListMusic size={15} />
      )}
      Playlist
      <select
        className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-950 p-2 text-ink-100"
        aria-label="Playlist track"
        title={
          film
            ? "Use Seek to move the video and playlist together"
            : "Jump to a track"
        }
        value={current[0] ?? ""}
        disabled={film}
        onChange={(e) => {
          const track = queue.find((t) => t.id === e.target.value);
          if (track?.playlistStartMs != null)
            send({ op: "seek", value: track.playlistStartMs });
        }}
      >
        {!current[0] && (
          <option value="" disabled>
            {status}
          </option>
        )}
        {queue.map((track, i) => (
          <option key={track.id} value={track.id}>
            {i + 1} · {track.name}
            {track.muted ? " · muted" : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

// Keep a drag local. Sending an ordered command for each pointer event would
// block an emergency control behind the previous round trips.
export function Slider({
  label,
  value,
  max = 100,
  min = 0,
  step = 1,
  unit = "%",
  commit,
}: {
  label: string;
  value: number | number[];
  max?: number;
  min?: number;
  step?: number;
  unit?: string;
  commit: (n: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const current = Array.isArray(value) ? value[0]! : value;
  const mixed = Array.isArray(value) && value.some((v) => v !== current);
  const shown = draft ?? Math.min(max, Math.round(current / step) * step);
  function finish() {
    if (draft != null && (mixed || draft !== current)) commit(draft);
    setDraft(undefined);
  }
  return (
    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span>{label}</span>
      <input
        aria-label={label}
        aria-valuetext={
          mixed && draft == null ? "Mixed across screens" : undefined
        }
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        className="min-w-12 flex-1 accent-ember-400"
        onChange={(event) => setDraft(event.currentTarget.valueAsNumber)}
        onPointerUp={finish}
        onKeyUp={finish}
        onBlur={finish}
        onPointerCancel={() => setDraft(undefined)}
      />
      <output className="min-w-12 text-right tabular-nums">
        {mixed && draft == null
          ? "Mixed"
          : (step < 1 ? shown.toFixed(2) : shown) + unit}
      </output>
    </label>
  );
}

export function PlaybackMixer({
  mixes,
  send,
}: {
  mixes: Playback[];
  send: Send;
}) {
  const mix = mixes[0];
  if (!mix) return null;
  const speakers = mixes.filter((m) => m.hasAudio !== false);
  const common = mix.tracks.filter((t) =>
    mixes.every((m) => m.tracks.some((v) => v.id === t.id)),
  );
  const video = common.some((t) => t.kind === "video");
  // A silent video still needs transport and trigger controls. A mixer
  // action must reach a real audio channel on every targeted display.
  const channels = common
    .map((track) => ({
      track,
      copies: speakers.flatMap((m) =>
        m.tracks.filter((t) => t.id === track.id && t.hasAudio !== false),
      ),
    }))
    .filter(({ copies }) => copies.length === mixes.length);
  // A group fader adds nothing for a single channel. Keep a previously
  // adjusted group reachable if a routing change leaves only one channel.
  const groups = [...new Set(channels.map(({ track }) => track.kind))].filter(
    (kind) =>
      channels.filter(({ track }) => track.kind === kind).length > 1 ||
      mixes.some((m) => (m.groups[kind] ?? 1) !== 1),
  );
  const music = speakers.filter((m) =>
    m.tracks.some((t) => t.kind === "music"),
  );
  const cues = common.filter((t) => t.manual || t.kind === "effect");
  const interrupted = mixes.some((m) => m.interrupted);
  // Stop audio leaves a film running. Only an explicit Resume audio can
  // restore its soundtrack, even if the GM pauses or restarts the picture.
  const stopped = speakers.some((m) => m.stopped);
  const paused = mixes.some((m) => m.paused) || (!video && stopped);
  const cueDisabled = (kind: string) =>
    paused || interrupted || (stopped && kind !== "video");
  const total = Math.min(...mixes.map((m) => m.seekMaxMs));
  const flag = (
    op: "mute" | "solo" | "duck",
    label: string,
    values: boolean[],
    trackId?: string,
  ) => {
    const active = values.every(Boolean);
    const mixed = !active && values.some(Boolean);
    return (
      <Button
        size="sm"
        variant={active ? "primary" : "ghost"}
        aria-pressed={mixed ? "mixed" : active}
        title={
          mixed
            ? "Mixed across screens. Click to enable for all selected screens."
            : undefined
        }
        onClick={() => send({ op, muted: !active, trackId })}
      >
        {mixed && <Minus size={12} className="text-amber-300" aria-hidden />}
        {label}
      </Button>
    );
  };
  return (
    <section
      className="space-y-4"
      onKeyDown={(event) => {
        if (event.repeat || !event.altKey || event.ctrlKey || event.metaKey)
          return;
        const cue = cues[Number(event.key) - 1];
        if (cue && !cueDisabled(cue.kind)) {
          event.preventDefault();
          send({ op: "trigger", trackId: cue.id });
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        {interrupted ? (
          <Button size="sm" onClick={() => send({ op: "retry" })}>
            Retry playback
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              onClick={() => send({ op: paused ? "play" : "pause" })}
            >
              {paused ? "Play" : "Pause"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => send({ op: "restart" })}
            >
              Restart
            </Button>
            {speakers.some((m) => !m.stopped) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => send({ op: "stop" })}
              >
                Stop audio
              </Button>
            )}
            {video && stopped && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => send({ op: "resumeAudio" })}
              >
                Resume audio
              </Button>
            )}
          </>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={() => send({ op: "takeover" })}
        >
          Take over playback
        </Button>
      </div>
      {!interrupted && (
        <>
          {!stopped && <PlaylistTransport mixes={mixes} send={send} />}
          <Slider
            label="Seek"
            value={(video ? mix.positionMs : playlistPosition(mix)) / 1000}
            max={total / 1000}
            step={0.01}
            unit=" s"
            commit={(s) => send({ op: "seek", value: Math.round(s * 1000) })}
          />
          {speakers.length > 0 && (
            <div className="space-y-2 rounded-lg bg-ink-800 p-3">
              <div className="flex flex-wrap items-center justify-end gap-2 [&>label]:basis-60">
                <Slider
                  label="Live volume"
                  value={speakers.map((m) => 100 * m.master)}
                  commit={(v) => send({ op: "level", value: v / 100 })}
                />
                {music.length > 0 &&
                  flag(
                    "duck",
                    "Duck music",
                    music.map((m) => m.duck),
                  )}
              </div>
              <p className="text-xs text-ink-300">
                Changes apply to this playback. Set saved levels in Scenes →
                Audio.
              </p>
            </div>
          )}
          {!!cues.length && (
            <div className="flex flex-wrap gap-2">
              {cues.map((t, i) => (
                <Button
                  key={t.id}
                  size="sm"
                  disabled={cueDisabled(t.kind)}
                  onClick={() => send({ op: "trigger", trackId: t.id })}
                >
                  {channelLabel(mix, t)}
                  {i < 9 && <kbd className="text-xs">Alt+{i + 1}</kbd>}
                </Button>
              ))}
            </div>
          )}
          {!!speakers.length &&
          speakers.some(
            (m) =>
              m.tracks.filter((t) => t.hasAudio !== false).length !==
              channels.length,
          ) ? (
            <p className="text-xs text-ink-300">
              Select an individual screen to adjust tracks routed to fewer
              screens.
            </p>
          ) : null}
          {groups.length > 0 && (
            <details className="space-y-3">
              <summary className="cursor-pointer text-xs text-ink-300">
                Group levels
              </summary>
              <div className="grid gap-3 sm:grid-cols-2">
                {groups.map((kind) => (
                  <Slider
                    key={kind}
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
          <div className="grid items-start gap-3 md:grid-cols-2">
            {channels.map(({ track: t, copies }) => (
              <section
                key={t.id}
                aria-label={channelLabel(mix, t)}
                className="space-y-3 rounded-lg bg-ink-950 p-3"
              >
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 break-words">
                    {channelLabel(mix, t)}
                  </span>
                  {flag(
                    "mute",
                    "Mute",
                    copies.map((v) => v.muted),
                    t.id,
                  )}
                  {flag(
                    "solo",
                    "Solo",
                    copies.map((v) => v.solo),
                    t.id,
                  )}
                </div>
                <Slider
                  label="Level"
                  value={copies.map((v) => 100 * v.level)}
                  commit={(v) =>
                    send({ op: "level", trackId: t.id, value: v / 100 })
                  }
                />
                <details className="space-y-2">
                  <summary className="cursor-pointer text-xs text-ink-300">
                    Pan &amp; fades
                  </summary>
                  <Slider
                    label="Pan"
                    min={-100}
                    value={copies.map((v) => 100 * v.pan)}
                    commit={(v) =>
                      send({ op: "pan", trackId: t.id, value: v / 100 })
                    }
                  />
                  <Slider
                    label="Fade in"
                    value={copies.map((v) => v.fadeInMs)}
                    max={60000}
                    unit=" ms"
                    commit={(value) =>
                      send({ op: "fadeIn", trackId: t.id, value })
                    }
                  />
                  <Slider
                    label="Fade out"
                    value={copies.map((v) => v.fadeOutMs)}
                    max={60000}
                    unit=" ms"
                    commit={(value) =>
                      send({ op: "fadeOut", trackId: t.id, value })
                    }
                  />
                </details>
              </section>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
