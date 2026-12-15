import { AudioLines, LoaderCircle, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/Button";
import { EmergencyStop } from "@/features/scenes/EmergencyBlank";
import { SceneDialog } from "@/features/scenes/SceneDialog";
import type { PlaybackControl, ScreenSummary } from "@/lib/types";
import { errorMessage } from "@/lib/tauri";
import { PlaybackMixer } from "./PlaybackMixer";
import { Slider } from "./PlaybackSlider";
import type { createScreenController } from "./screen-controller";
import { pendingCue, screenAudience } from "./screen-status";

type Controller = ReturnType<typeof createScreenController>;

function Calibration({
  screen,
  send,
}: {
  screen: ScreenSummary;
  send: (control: PlaybackControl) => void;
}) {
  const mix = screen.calibration;
  if (!mix || !screen.mediaCapabilities?.audio) return null;
  return (
    <details className="space-y-3 text-xs">
      <summary className="cursor-pointer">
        <span className="sr-only">Screen {screen.target} · </span>Speaker
        settings
        {mix.muted
          ? " · muted"
          : mix.volume !== 1
            ? " · " + Math.round(100 * mix.volume) + "%"
            : ""}
      </summary>
      <p className="text-ink-300">
        Applies across scenes while this screen is paired.
      </p>
      <Slider
        label="Speaker level"
        value={100 * mix.volume}
        commit={(v) => send({ op: "calibrate", value: v / 100 })}
      />
      <Slider
        label="Delay"
        value={mix.delayMs}
        max={2000}
        unit=" ms"
        commit={(delayMs) => send({ op: "calibrate", delayMs })}
      />
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={mix.muted}
          onChange={(e) => send({ op: "calibrate", muted: e.target.checked })}
        />
        Mute this speaker
      </label>
    </details>
  );
}

export function NowPlaying({ controller }: { controller: Controller }) {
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
  const hasSpeakers = screens.some(
    (s) => s.calibration && s.mediaCapabilities?.audio,
  );
  if (
    !status ||
    (!playing.length && !hasSpeakers && !pending && !failed && !open)
  )
    return null;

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
  // Open on confirmed playback for the current selection. Mixed destinations
  // require an explicit choice, even when only one screen is playing audio.
  const blocked = switching || uncertain;
  const active =
    !blocked &&
    options.find(
      (option) =>
        option.group.length === targets.length &&
        option.group.every((s, i) => s === targets[i]),
    );
  const notice = switching
    ? "Switching screens…"
    : uncertain
      ? "Playback unconfirmed. Waiting for the screens to reconnect."
      : "";
  const indicator = failed
    ? "Check playback"
    : pending
      ? "Buffering…"
      : "Live mix and speaker settings";
  async function send(cmd: PlaybackControl, group: ScreenSummary[]) {
    if (!status || sending || blocked) return;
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
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        title={indicator}
        aria-description={indicator}
        className="shrink-0"
        aria-haspopup="dialog"
        onClick={() => {
          setError("");
          select(active ? active.key : "");
          setOpen(true);
        }}
      >
        {failed ? (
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
        )}
        Now playing
      </Button>
      {open && (
        <SceneDialog
          title="Now playing"
          wide={options.length > 0}
          close={() => setOpen(false)}
          emergency={
            <div className="flex flex-wrap items-center gap-2">
              <EmergencyStop controller={controller} />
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
          {notice && (
            <p role="status" className="text-amber-200">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="text-red-300">
              {error}
            </p>
          )}
          <div
            className={
              options.length
                ? "grid gap-5 md:grid-cols-[minmax(14rem,1fr)_minmax(0,3fr)]"
                : "grid gap-4"
            }
          >
            <div
              className={
                "order-last min-w-0 space-y-3" +
                (options.length ? " md:order-first" : "")
              }
            >
              {screens.map((s) => (
                <section
                  key={[status.epoch, s.target, s.pairingRevision].join("-")}
                  className="space-y-2 rounded-lg bg-ink-950 p-3 text-xs"
                >
                  <b className="block">Screen {s.target}</b>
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
                        disabled={blocked || sending}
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
                  <fieldset className="min-w-0" disabled={blocked || sending}>
                    <Calibration
                      screen={s}
                      send={(cmd) => void send(cmd, [s])}
                    />
                  </fieldset>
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
              {options.length ? (
                <>
                  <select
                    aria-label="Playback group or screen"
                    className="w-full rounded border border-ink-700 bg-ink-950 p-2"
                    value={target?.key ?? ""}
                    disabled={blocked || sending}
                    onChange={(e) => {
                      setError("");
                      select(e.target.value);
                    }}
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
                    <fieldset className="min-w-0" disabled={blocked || sending}>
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
                    : hasSpeakers
                      ? "No scene media playing. You can still adjust each screen’s speaker settings."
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
