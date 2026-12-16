import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { PlayerDisplay } from "@/features/table/PlayerDisplay";
import { useCampaignStore } from "@/stores/campaign-store";
import type { ScreenSummary } from "@/lib/types";
import { canManageMedia, sceneCutUrl } from "@/lib/tauri";
import { trackCut } from "../media-model";
import { TrialSound } from "../VisualCueTrial";
import { usePreviewTrials } from "../use-visual-trial";
import { isWeather, effectSlot, replacing } from "../visual-presets";
import { visibleVideos, type Library, type Scene } from "../model";

// Only the letterboxing depends on the display. Match integer dimensions
// exactly so nearby aspect ratios still get separate previews.
function aspectRatio([width, height]: [number, number]) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return width / a + "/" + height / a;
}

function previewGroups(canvas: Scene["canvas"], targets?: ScreenSummary[]) {
  const groups = new Map<
    string,
    { dimensions: [number, number]; labels: string[] }
  >();
  if (!targets) {
    // A draft stores a ratio (usually 16 by 9), not a display resolution.
    // Give text, WebGL and fitted marks a realistic private viewport.
    const scale = Math.max(1, Math.floor(1920 / Math.max(...canvas)));
    groups.set(canvas.join("/"), {
      dimensions: [canvas[0] * scale, canvas[1] * scale],
      labels: [],
    });
  }
  for (const { target, dimensions } of targets ?? []) {
    if (!dimensions) continue;
    const aspect = aspectRatio(dimensions);
    const group = groups.get(aspect) ?? { dimensions, labels: [] as string[] };
    group.labels.push(`Screen ${target} (${dimensions.join("×")})`);
    groups.set(aspect, group);
  }
  return groups;
}

const now = () => performance.now();

function PrivateDisplay(props: ComponentProps<typeof PlayerDisplay>) {
  const [unavailable, setUnavailable] = useState(false);
  return (
    <>
      <PlayerDisplay
        {...props}
        onStatus={(state) => setUnavailable(state === "unavailable")}
      />
      {unavailable && (
        <p
          role="status"
          className="absolute inset-x-0 bottom-0 bg-black/80 p-2 text-center text-xs text-amber-300"
        >
          {props.localVideo
            ? "Video unavailable in this private preview"
            : "Private preview unavailable"}
        </p>
      )}
    </>
  );
}

// A private rehearsal uses the same transport clock and channel layout as
// a TV. Source URLs stay local to this adapter and never enter a snapshot.
function privateVideo(scene: Scene, library: Library, campaignId?: string) {
  if (!campaignId || !canManageMedia()) return;
  const sources = new Map<string, { src: string; label: string }>();
  const tracks = [];
  for (const track of visibleVideos(scene)) {
    const cut = trackCut(track, library);
    if (!cut) continue;
    sources.set(track.id, {
      src: sceneCutUrl(campaignId, track.clipId, cut.id, cut.revision, "video"),
      label: "Poster for " + track.name,
    });
    tracks.push({
      ...track,
      rate: track.video.rate,
      durationMs: cut.endMs - cut.startMs,
    });
  }
  if (tracks.length)
    return {
      tracks,
      localVideo: (id: string) => sources.get(id)!,
    };
}

export function PreviewFrames({
  scene,
  library,
  data,
  poster,
  fade = false,
  targets,
  live,
}: {
  scene: Scene;
  library: Library;
  data: string;
  poster?: boolean;
  fade?: boolean;
  targets?: ScreenSummary[];
  live?: boolean;
}) {
  const {
    foreground: trial,
    weather,
    toggle,
    stopWeather,
    art,
    visual,
  } = usePreviewTrials(scene, live);
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const media = useMemo(
    () => (poster ? undefined : privateVideo(scene, library, campaignId)),
    [scene, library, poster, campaignId],
  );
  const [start, setStart] = useState<number>();
  const playing = start !== undefined && !!media && !live;
  // One deadline for the controls and linked audition, irrespective of the
  // number of display sizes. The display itself owns the drawing lifetime.
  useEffect(() => {
    const first = Math.min(
      visual.endMs ?? Infinity,
      ...visual.weather.layers.map((l) => l.endMs),
    );
    if (!Number.isFinite(first)) return;
    const timer = window.setTimeout(
      () => {
        const due = now() + 1;
        if (visual.endMs !== undefined && visual.endMs <= due) trial.stop();
        for (const layer of visual.weather.layers)
          if (layer.endMs <= due) stopWeather(layer.seq);
      },
      Math.max(1, Math.ceil(first - now())),
    );
    return () => window.clearTimeout(timer);
  }, [visual, trial, stopWeather]);
  const playback = useMemo(
    () =>
      media && {
        nowMs: 0,
        current: {
          id: "rehearsal",
          seq: 0,
          positionMs: 0,
          startMs: start ?? 0,
          paused: !playing,
          tracks: playing
            ? media.tracks
            : media.tracks.map((track) => ({ ...track, manual: true })),
        },
      },
    [media, start, playing],
  );
  const output = {
    state: "present",
    // Toggling the Show option rehearses the same 180 ms TV transition.
    revision: fade ? 1 : 0,
    fade,
    frame: "draft",
    still: "data:image/png;base64," + data,
    visual,
    playback,
  };
  const captions = targets && targets.length > 1;
  return (
    <>
      {Array.from(
        previewGroups(scene.canvas, targets),
        ([ratio, { dimensions, labels }]) => (
          <figure key={ratio}>
            <div
              className="relative mx-auto flex w-full items-center justify-center overflow-hidden rounded bg-black"
              style={{
                aspectRatio: ratio,
                maxHeight: "55dvh",
                maxWidth: `calc(55dvh * ${ratio})`,
              }}
            >
              <PrivateDisplay
                dimensions={dimensions}
                title={
                  captions
                    ? "Public frame"
                    : labels.length
                      ? "Public frame for " + labels[0]
                      : "Public frame at " + ratio
                }
                output={output}
                localVideo={media?.localVideo}
                now={now}
              />
            </div>
            {captions && (
              <figcaption className="mt-1 text-center text-xs text-ink-300">
                {labels.join(", ")}
              </figcaption>
            )}
          </figure>
        ),
      )}
      {media && !live && (
        <button
          type="button"
          aria-pressed={playing}
          onClick={() => setStart(playing ? undefined : Math.floor(now()))}
          className="rounded-md border border-ink-700 px-2.5 py-2 text-xs hover:border-ember-400 aria-pressed:border-ember-500"
        >
          {playing ? "Stop video preview" : "Play video privately"} · muted
        </button>
      )}
      {!!scene.visualCues?.length && (
        <section aria-label="Preview visual cues" className="mt-3 space-y-2">
          <p className="text-xs text-ink-300">
            Visual cues · Try here is private
            {canManageMedia() &&
              scene.visualCues.some((cue) => cue.trackId) &&
              " · Includes linked sounds on this device"}
          </p>
          {trial.playingCue?.trackId && (
            <TrialSound
              key={trial.playingCue.id}
              cue={trial.playingCue}
              scene={scene}
              library={library}
            />
          )}
          {weather.map(
            (cue) =>
              cue.trackId && (
                <TrialSound
                  key={cue.id}
                  cue={cue}
                  scene={scene}
                  library={library}
                />
              ),
          )}
          {art && <p role="status">{art.problem ?? "Checking artwork…"}</p>}
          {trial.problem && (
            <p role="alert" className="text-xs text-amber-300">
              {trial.problem}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {scene.visualCues.map((cue) => {
              const previous = replacing(
                cue,
                trial.playingCue ? [...weather, trial.playingCue] : weather,
              );
              return (
                <button
                  type="button"
                  key={cue.id}
                  disabled={live}
                  aria-pressed={
                    isWeather(cue.kind)
                      ? weather.includes(cue)
                      : trial.playingCue === cue
                  }
                  onClick={() => toggle(cue)}
                  className="max-w-full rounded-md border border-ink-700 px-2.5 py-2 text-xs break-words hover:border-ember-400 aria-pressed:border-ember-400 aria-pressed:bg-ember-500/15 aria-pressed:text-ember-300 disabled:opacity-50"
                >
                  {cue.name}
                  {cue.cueEvent === "show"
                    ? " · On Show"
                    : cue.cueEvent === "turn"
                      ? " · Public turn"
                      : ""}{" "}
                  ·{" "}
                  {weather.includes(cue) || trial.playingCue === cue
                    ? "Stop"
                    : "Try here"}
                  <span className="block text-[11px] text-ink-300">
                    {effectSlot(cue.kind)}
                    {previous && " · Replaces " + previous}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
