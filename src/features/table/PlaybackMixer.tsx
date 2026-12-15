import { Minus } from "lucide-react";
import { Slider } from "./PlaybackSlider";
import { PlaylistTransport } from "./PlaylistTransport";
import { playlistPosition } from "./screen-playback";
import { LiveAudioGroups, CueButtons } from "./LiveAudioGroups";
import { Button } from "@/components/Button";
import { groupedChannelLabel } from "@/features/scenes/channel-label";
import type { Playback, PlaybackControl } from "@/lib/types";

type Send = (control: PlaybackControl) => void;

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
      label: groupedChannelLabel(mix, track),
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
    m.tracks.some((t) => t.lowerDuringCues ?? t.kind === "music"),
  );
  const grouped = mixes.some((m) => m.audioGroups?.length);
  const cues = common.filter(
    (t) => t.manual || (!t.groupId && t.kind === "effect"),
  );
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
  const channelControls = (
    <div className="grid items-start gap-3 md:grid-cols-2">
      {channels.map(({ track: t, copies, label }) => (
        <section
          key={t.id}
          aria-label={label}
          className="space-y-3 rounded-lg bg-ink-950 p-3"
        >
          <div className="flex items-center gap-1">
            <span className="min-w-0 flex-1 break-words">{label}</span>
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
            commit={(v) => send({ op: "level", trackId: t.id, value: v / 100 })}
          />
          <details className="space-y-2">
            <summary className="cursor-pointer text-xs text-ink-300">
              Pan &amp; fades
            </summary>
            <Slider
              label="Pan"
              min={-100}
              value={copies.map((v) => 100 * v.pan)}
              commit={(v) => send({ op: "pan", trackId: t.id, value: v / 100 })}
            />
            <Slider
              label="Fade in"
              value={copies.map((v) => v.fadeInMs)}
              max={60000}
              unit=" ms"
              commit={(value) => send({ op: "fadeIn", trackId: t.id, value })}
            />
            <Slider
              label="Fade out"
              value={copies.map((v) => v.fadeOutMs)}
              max={60000}
              unit=" ms"
              commit={(value) => send({ op: "fadeOut", trackId: t.id, value })}
            />
          </details>
        </section>
      ))}
    </div>
  );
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
          {!grouped && !stopped && (
            <PlaylistTransport mixes={mixes} send={send} />
          )}
          {(!grouped || video) && (
            <Slider
              label={grouped ? "Seek entire scene" : "Seek"}
              value={(video ? mix.positionMs : playlistPosition(mix)) / 1000}
              max={total / 1000}
              step={0.01}
              unit=" s"
              commit={(s) => send({ op: "seek", value: Math.round(s * 1000) })}
            />
          )}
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
          {grouped && (
            <LiveAudioGroups
              mixes={mixes}
              common={common}
              cues={cues}
              send={send}
              disabled={paused || stopped}
            />
          )}
          <CueButtons
            tracks={cues.filter((t) => !t.groupId)}
            mixes={mixes}
            cues={cues}
            send={send}
            disabled={cueDisabled}
          />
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
          {!grouped && groups.length > 0 && (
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
          {grouped ? (
            <details className="space-y-2">
              <summary className="cursor-pointer text-xs text-ink-300">
                Individual channels · {channels.length}
              </summary>
              {channelControls}
            </details>
          ) : (
            channelControls
          )}
        </>
      )}
    </section>
  );
}
