import { useState } from "react";
import { Button } from "@/components/Button";
import type { Playback, PlaybackControl } from "@/lib/types";

type Send = (control: PlaybackControl) => void;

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
  value: number;
  max?: number;
  min?: number;
  step?: number;
  unit?: string;
  commit: (n: number) => void;
}) {
  const [draft, setDraft] = useState<number>();
  const shown = draft ?? Math.min(max, Math.round(value / step) * step);
  function finish() {
    if (draft != null && draft !== value) commit(draft);
    setDraft(undefined);
  }
  return (
    <label className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span>{label}</span>
      <input
        aria-label={label}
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
        {step < 1 ? shown.toFixed(2) : shown}
        {unit}
      </output>
    </label>
  );
}

/** The session strip and full mixer use the same ordered playback commands. */
export function MasterControls({
  mix,
  send,
  inline = false,
}: {
  mix: Playback;
  send: Send;
  inline?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <div
        className={
          inline ? "hidden w-52 @min-[31rem]:flex" : "flex min-w-0 flex-1"
        }
      >
        <Slider
          label={inline ? "Live master" : "Master"}
          value={100 * mix.master}
          commit={(v) => send({ op: "level", value: v / 100 })}
        />
      </div>
      <Button
        size="sm"
        variant={mix.duck ? "primary" : "ghost"}
        aria-pressed={mix.duck}
        onClick={() => send({ op: "duck", muted: !mix.duck })}
      >
        Duck music
      </Button>
    </div>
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
  const channels = speakers.length ? common : [];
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
    op: "mute" | "solo",
    label: string,
    active: boolean,
    trackId: string,
  ) => (
    <Button
      size="sm"
      variant={active ? "primary" : "ghost"}
      aria-pressed={active}
      onClick={() => send({ op, muted: !active, trackId })}
    >
      {label}
    </Button>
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
          <Slider
            label="Seek"
            value={mix.positionMs / 1000}
            max={total / 1000}
            step={0.01}
            unit=" s"
            commit={(s) => send({ op: "seek", value: Math.round(s * 1000) })}
          />
          {speakers[0] && <MasterControls mix={speakers[0]} send={send} />}
          {!!cues.length && (
            <div className="flex flex-wrap gap-2">
              {cues.map((t, i) => (
                <Button
                  key={t.id}
                  size="sm"
                  disabled={cueDisabled(t.kind)}
                  onClick={() => send({ op: "trigger", trackId: t.id })}
                >
                  {t.name}
                  {i < 9 && <kbd className="text-xs">Alt+{i + 1}</kbd>}
                </Button>
              ))}
            </div>
          )}
          {!!speakers.length &&
          mixes.some((m) => m.tracks.length !== channels.length) ? (
            <p className="text-xs text-ink-300">
              Select an individual screen to adjust tracks routed to fewer
              screens.
            </p>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            {[...new Set(channels.map((t) => t.kind))].map((kind) => (
              <Slider
                key={kind}
                label={kind + " group"}
                value={(mix.groups[kind] ?? 1) * 100}
                commit={(v) =>
                  send({ op: "group", trackId: kind, value: v / 100 })
                }
              />
            ))}
          </div>
          <div className="grid items-start gap-3 md:grid-cols-2">
            {channels.map((t) => (
              <section
                key={t.id}
                className="space-y-3 rounded-lg bg-ink-950 p-3"
              >
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 break-words">{t.name}</span>
                  {flag("mute", "Mute", t.muted, t.id)}
                  {flag("solo", "Solo", t.solo, t.id)}
                </div>
                <Slider
                  label="Level"
                  value={100 * t.level}
                  commit={(v) =>
                    send({ op: "level", trackId: t.id, value: v / 100 })
                  }
                />
                <Slider
                  label="Pan"
                  min={-100}
                  value={100 * t.pan}
                  commit={(v) =>
                    send({ op: "pan", trackId: t.id, value: v / 100 })
                  }
                />
                <details>
                  <summary className="cursor-pointer text-xs text-ink-300">
                    Fades
                  </summary>
                  <Slider
                    label="Fade in"
                    value={t.fadeInMs}
                    max={60000}
                    unit=" ms"
                    commit={(value) =>
                      send({ op: "fadeIn", trackId: t.id, value })
                    }
                  />
                  <Slider
                    label="Fade out"
                    value={t.fadeOutMs}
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
