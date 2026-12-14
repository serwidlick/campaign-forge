import { AudioLines, VolumeX } from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/Button";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import { SceneAlert } from "@/features/scenes/SceneAlert";
import type { PlaybackControl, ScreenStatus, ScreenSummary } from "@/lib/types";
import { errorMessage } from "@/lib/tauri";
import { MasterControls, PlaybackMixer, Slider } from "./PlaybackMixer";
import type { createScreenController } from "./screen-controller";
import { pendingCue, screenAudience } from "./screen-status";

type Controller = ReturnType<typeof createScreenController>;
type Props = {
  controller: Controller;
  status: ScreenStatus;
  screen: ScreenSummary;
};

export function Calibration({ controller, status, screen }: Props) {
  const [error, setError] = useState("");
  const mix = screen.calibration;
  if (!mix || !screen.mediaCapabilities?.audio) return null;
  function set(patch: Partial<NonNullable<ScreenSummary["calibration"]>>) {
    if (!mix) return;
    const { volume, muted, delayMs } = patch;
    setError("");
    void controller
      .playback(status, screen, {
        op: "calibrate",
        value: volume,
        muted,
        delayMs,
      })
      .catch((e) => setError(errorMessage(e)));
  }
  return (
    <details className="space-y-3 text-xs">
      <summary className="cursor-pointer">
        Screen {screen.target} · speaker settings{mix.muted ? " · muted" : ""}
      </summary>
      <Slider
        label="Volume"
        value={100 * mix.volume}
        commit={(v) => set({ volume: v / 100 })}
      />
      <Slider
        label="Delay"
        value={mix.delayMs}
        max={2000}
        unit=" ms"
        commit={(delayMs) => set({ delayMs })}
      />
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={mix.muted}
          onChange={(e) => set({ muted: e.target.checked })}
        />
        Mute this speaker
      </label>
      {error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
    </details>
  );
}

export function NowPlaying({
  controller,
  inline = false,
}: {
  controller: Controller;
  inline?: boolean;
}) {
  const status = useStore(controller.state, (s) => s.status);
  const uncertain = useStore(controller.state, (s) => s.uncertain);
  const switching = useStore(controller.state, (s) => s.busy === "select");
  const [open, setOpen] = useState(false);
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const { screens, targets } = screenAudience(status);
  const pending = screens.some((s) => s.pendingPlayback);
  const failed = screens.some(
    (s) =>
      s.playbackError ||
      s.playback?.interrupted ||
      s.playback?.status === "blocked",
  );
  const playing = screens.filter((s) => s.playback);
  if (!status || (!playing.length && !pending && !failed && !open))
    return inline ? <span className="text-ink-400">No live media</span> : null;

  const options = Array.from(
    new Set(playing.map((s) => s.playback!.id)),
  ).flatMap((id) => {
    const group = playing.filter((s) => s.playback!.id === id);
    const name = group[0]!.playback!.name;
    return [
      ...(group.length > 1
        ? [
            {
              key: id + "-group-" + group.map((s) => s.target).join("-"),
              label:
                name + " · Screens " + group.map((s) => s.target).join(", "),
              group,
            },
          ]
        : []),
      ...group.map((s) => ({
        key: id + "-" + s.target,
        label: name + " · Screen " + s.target,
        group: [s],
      })),
    ];
  });
  // Never silently redirect cues when a different GM splits or replaces a group.
  const target = options.find((t) => t.key === selected);
  // The strip follows the screen picker, never the queued scene. Mixed
  // destinations require an explicit target in the full mixer.
  const active =
    inline && !uncertain && !switching
      ? options.find(
          (option) =>
            option.group.length === targets.length &&
            option.group.every((s, i) => s === targets[i]),
        )
      : undefined;
  const speaker = active?.group.find(
    (s) => s.playback?.hasAudio !== false,
  )?.playback;
  const label = pending
    ? "Buffering…"
    : failed
      ? "Check playback"
      : "Now playing";
  const liveLabel = switching
    ? "Switching screens…"
    : uncertain
      ? "Playback unconfirmed"
      : (active?.label ?? (playing.length ? "Choose live mix" : label));
  async function send(cmd: PlaybackControl, group: ScreenSummary[]) {
    if (!status || sending) return;
    setSending(true);
    setError("");
    try {
      await controller.playback(
        status,
        group[0]!,
        cmd,
        group.length > 1 ? group : undefined,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }
  const trigger = (
    <Button
      size="sm"
      variant="ghost"
      title={inline ? "Open live mixer · " + liveLabel : undefined}
      className={
        (inline ? "min-w-0 flex-1 " : "shrink-0 ") +
        (failed ? "text-amber-200" : "")
      }
      aria-haspopup="dialog"
      onClick={() => {
        setError("");
        select((inline ? active : options[0])?.key ?? "");
        setOpen(true);
      }}
    >
      <AudioLines
        size={14}
        className={active && !failed ? "shrink-0 text-emerald-300" : "shrink-0"}
      />
      <span className="truncate">{inline ? liveLabel : label}</span>
    </Button>
  );
  return (
    <>
      {inline ? (
        <div
          role="group"
          aria-label="Live mix"
          className="@container relative flex w-full min-w-0 items-center gap-1"
        >
          {trigger}
          {active &&
            speaker &&
            !active.group.some((s) => s.playback?.interrupted) && (
              <fieldset
                key={active.key}
                disabled={sending}
                className="shrink-0"
              >
                <MasterControls
                  inline
                  mix={speaker}
                  send={(cmd) => void send(cmd, active.group)}
                />
              </fieldset>
            )}
          <Button
            size="sm"
            variant="danger"
            aria-label="Stop all audio"
            title="Stop all audio · Ctrl+Shift+M"
            className="shrink-0"
            onClick={() => void controller.stopAudio(status)}
          >
            <VolumeX size={14} />
            <span className="hidden @min-[40rem]:inline">Stop all audio</span>
          </Button>
          {!open && error && (
            <div className="absolute top-full right-0 z-10 mt-2 max-h-[30dvh] max-w-full overflow-auto overscroll-contain">
              <SceneAlert inline message={error} dismiss={() => setError("")} />
            </div>
          )}
        </div>
      ) : (
        trigger
      )}
      {open && (
        <SceneDialog
          title="Now playing"
          wide
          close={() => setOpen(false)}
          emergency={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="text-red-200"
                title="Ctrl+Shift+M"
                onClick={() => void controller.stopAudio(status)}
              >
                Stop all audio
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void controller.blank(status, 0)}
              >
                Blank all
              </Button>
            </div>
          }
        >
          <div className="grid gap-5 md:grid-cols-[minmax(14rem,1fr)_3fr]">
            <div className="space-y-3">
              {screens.map((s) => (
                <section
                  key={[status.epoch, s.target, s.pairingRevision].join("-")}
                  className="space-y-2 rounded-lg bg-ink-950 p-3 text-xs"
                >
                  <b>Screen {s.target}</b>
                  {s.playback && (
                    <p className="break-words">
                      {s.playback.name} · {s.playback.status}
                      {s.playback.stopped && s.playback.hasAudio !== false
                        ? " · audio stopped"
                        : ""}
                    </p>
                  )}
                  {s.pendingPlayback && (
                    <>
                      <p role="status" className="break-words">
                        {pendingCue(s)}
                      </p>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void send(
                            { op: "cancel", id: s.pendingPlayback!.id },
                            [s],
                          )
                        }
                      >
                        Cancel switch
                      </Button>
                    </>
                  )}
                  {s.playbackError && (
                    <p role="alert" className="text-amber-200">
                      {s.playbackError}
                    </p>
                  )}
                  {s.playback?.status === "blocked" && (
                    <p className="text-amber-200">
                      Choose Enable sound on this screen.
                    </p>
                  )}
                  <Calibration
                    controller={controller}
                    status={status}
                    screen={s}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void controller.blank(status, s.target)}
                  >
                    Blank Screen {s.target}
                  </Button>
                </section>
              ))}
            </div>
            <div className="min-w-0 space-y-4">
              {error && (
                <p role="alert" className="text-red-300">
                  {error}
                </p>
              )}
              {options.length ? (
                <>
                  <select
                    aria-label="Playback group or screen"
                    className="w-full rounded border border-ink-700 bg-ink-950 p-2"
                    value={target?.key ?? ""}
                    onChange={(e) => select(e.target.value)}
                  >
                    {!target && (
                      <option disabled value="">
                        Choose a playback group or screen
                      </option>
                    )}
                    {options.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  {target && (
                    <fieldset disabled={sending}>
                      <PlaybackMixer
                        key={target.key}
                        mixes={target.group.map((s) => s.playback!)}
                        send={(cmd) => void send(cmd, target.group)}
                      />
                    </fieldset>
                  )}
                </>
              ) : (
                <p>
                  {pending
                    ? "Keeping the current scene until every screen is ready."
                    : "No scene media playing."}
                </p>
              )}
            </div>
          </div>
        </SceneDialog>
      )}
    </>
  );
}
