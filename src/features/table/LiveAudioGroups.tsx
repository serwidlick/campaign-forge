import { AudioLines, ListMusic, Mic, Pause, Play, Square } from "lucide-react";
import { Button } from "@/components/Button";
import { channelLabel } from "@/features/scenes/channel-label";
import type { Playback, PlaybackControl } from "@/lib/types";
import { Slider } from "./PlaybackSlider";
import { PlaylistTransport } from "./PlaylistTransport";

type Tracks = Playback["tracks"];
type Mixer = {
  mixes: Playback[];
  cues: Tracks;
  send: (control: PlaybackControl) => void;
};

export function CueButtons({
  tracks,
  mixes,
  cues,
  send,
  disabled,
}: Mixer & {
  tracks: Tracks;
  disabled: (kind: string) => boolean;
}) {
  if (!tracks.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {tracks.map((t) => {
        const i = cues.indexOf(t);
        const label = channelLabel(mixes[0]!, t);
        const active =
          t.groupId &&
          mixes.some((m) => m.tracks.some((v) => v.id === t.id && v.cueActive));
        return (
          <div key={t.id} className="flex min-w-0 items-center gap-1">
            <Button
              size="sm"
              variant={!t.groupId || active ? "primary" : "ghost"}
              className="min-w-0 border border-ink-700"
              disabled={disabled(t.kind)}
              onClick={() => send({ op: "trigger", trackId: t.id })}
            >
              <span className="truncate">{label}</span>
              {i >= 0 && i < 9 && <kbd className="text-xs">Alt+{i + 1}</kbd>}
            </Button>
            {active && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={"Stop " + label}
                onClick={() => send({ op: "stopCue", trackId: t.id })}
              >
                <Square size={13} /> Stop
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

const modes = {
  playlist: { label: "Playlist", Icon: ListMusic },
  together: { label: "Together", Icon: AudioLines },
  cues: { label: "Cues", Icon: Mic },
};

export function LiveAudioGroups({
  mixes,
  common,
  cues,
  send,
  disabled,
}: Mixer & {
  common: Tracks;
  disabled: boolean;
}) {
  const mix = mixes[0]!;
  // A command applies to every selected destination. Never use a group
  // that is missing on one of them, even when its name is identical.
  return mix.audioGroups?.map((group) => {
    const copies = mixes.flatMap(
      (m) =>
        m.audioGroups?.filter(
          (g) => g.id === group.id && g.mode === group.mode,
        ) ?? [],
    );
    if (copies.length !== mixes.length) return null;
    const tracks = common.filter((t) => t.groupId === group.id);
    const { Icon, label } = modes[group.mode];
    const paused = copies.every((g) => g.paused);
    const mixed = !paused && copies.some((g) => g.paused);
    return (
      <section
        key={group.id}
        className="min-w-0 space-y-2 border-t border-ink-700 pt-3"
        aria-label={group.name}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-1 basis-36 items-center gap-2">
            <Icon size={15} className="shrink-0 text-ember-400" />
            <strong className="break-words min-w-0 text-sm">
              {group.name}
            </strong>
            <span className="text-xs text-ink-300">{label}</span>
          </div>
          <div className="flex min-w-0 flex-1 basis-48">
            <Slider
              label="Volume"
              value={copies.map((g) => 100 * g.level)}
              commit={(v) =>
                send({ op: "group", trackId: group.id, value: v / 100 })
              }
            />
          </div>
          {group.mode !== "cues" && (
            <Button
              size="sm"
              disabled={disabled}
              aria-label={(paused ? "Resume " : "Pause ") + group.name}
              onClick={() =>
                send({ op: "groupPause", trackId: group.id, muted: !paused })
              }
            >
              {paused ? <Play size={13} /> : <Pause size={13} />}
              {paused ? "Resume" : mixed ? "Pause all" : "Pause"}
            </Button>
          )}
        </div>
        {group.mode === "playlist" ? (
          <PlaylistTransport group={group} mixes={mixes} send={send} />
        ) : group.mode === "cues" ? (
          <>
            <CueButtons
              tracks={tracks}
              mixes={mixes}
              cues={cues}
              send={send}
              disabled={() => disabled}
            />
            {group.duckMusic && (
              <p className="text-xs text-ink-300">
                Tracks set to lower during cues turn down.
              </p>
            )}
          </>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {tracks.map((t) => {
              const mutedCount = mixes.filter((m) =>
                m.tracks.some((v) => v.id === t.id && v.muted),
              ).length;
              const muted = mutedCount === mixes.length;
              const partialMute = mutedCount > 0 && !muted;
              return (
                <Button
                  key={t.id}
                  size="sm"
                  variant="ghost"
                  className="min-w-0 border border-ink-700"
                  aria-pressed={partialMute ? "mixed" : !muted}
                  aria-label={
                    partialMute
                      ? "Mute " + t.name + " on all selected screens"
                      : (muted ? "Unmute " : "Mute ") + t.name
                  }
                  onClick={() =>
                    send({ op: "mute", trackId: t.id, muted: !muted })
                  }
                >
                  <span
                    className={
                      "size-1.5 shrink-0 rounded-full " +
                      (partialMute
                        ? "bg-amber-300"
                        : muted || paused || disabled
                          ? "bg-ink-400"
                          : "bg-emerald-400")
                    }
                  />
                  <span className="truncate">{t.name}</span>
                  {partialMute ? (
                    <span className="shrink-0 text-amber-300">
                      Mixed · Mute all
                    </span>
                  ) : muted ? (
                    " · Muted"
                  ) : null}
                </Button>
              );
            })}
          </div>
        )}
      </section>
    );
  });
}
