import type { ScreenSummary } from "@/lib/types";
import { canManageMedia } from "@/lib/tauri";
import { MediaPreview } from "../MediaPreview";
import { TrialSound, VisualCueTrial } from "../VisualCueTrial";
import { usePreviewTrials } from "../use-visual-trial";
import { isWeather } from "../visual-presets";
import type { Library, Scene } from "../model";

// Only the letterboxing depends on the display. Match integer dimensions
// exactly so nearby aspect ratios still get separate previews.
function aspectRatio([width, height]: [number, number]) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return width / a + "/" + height / a;
}

function previewGroups(canvas: Scene["canvas"], targets?: ScreenSummary[]) {
  const groups = new Map<string, string[]>();
  if (!targets) groups.set(canvas.join("/"), []);
  for (const { target, dimensions } of targets ?? []) {
    if (!dimensions) continue;
    const aspect = aspectRatio(dimensions);
    const labels = groups.get(aspect) ?? [];
    labels.push(`Screen ${target} (${dimensions.join("×")})`);
    groups.set(aspect, labels);
  }
  return groups;
}

export function PreviewFrames({
  scene,
  library,
  data,
  poster,
  targets,
  live,
}: {
  scene: Scene;
  library: Library;
  data: string;
  poster?: boolean;
  targets?: ScreenSummary[];
  live?: boolean;
}) {
  const {
    foreground: trial,
    weather,
    toggle,
    stopWeather,
  } = usePreviewTrials(scene, live);
  const aspect = scene.canvas[0] / scene.canvas[1];
  const src = "data:image/png;base64," + data;
  const captions = targets && targets.length > 1;
  return (
    <>
      {Array.from(previewGroups(scene.canvas, targets), ([ratio, labels]) => (
        <figure key={ratio}>
          <div
            className="mx-auto flex w-full items-center justify-center overflow-hidden rounded bg-black"
            style={{
              aspectRatio: ratio,
              maxHeight: "55dvh",
              maxWidth: `calc(55dvh * ${ratio})`,
            }}
          >
            <div
              className="relative"
              style={{
                aspectRatio: aspect,
                width: `min(100%,calc(${100 * aspect}% / (${ratio})))`,
              }}
            >
              {!poster && <MediaPreview scene={scene} library={library} />}
              <img
                className="absolute inset-0 size-full object-contain"
                src={src}
                alt={
                  captions
                    ? "Public frame"
                    : labels.length
                      ? "Public frame for " + labels[0]
                      : "Public frame at " + ratio
                }
              />
              {!live &&
                weather.map((cue) => (
                  <VisualCueTrial
                    key={cue.kind}
                    cue={cue}
                    onFinish={() => stopWeather(cue)}
                  />
                ))}
              {!live && trial.effect && (
                <VisualCueTrial cue={trial.effect} onFinish={trial.stop} />
              )}
            </div>
          </div>
          {captions && (
            <figcaption className="mt-1 text-center text-xs text-ink-300">
              {labels.join(", ")}
            </figcaption>
          )}
        </figure>
      ))}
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
          {trial.problem && (
            <p role="alert" className="text-xs text-amber-300">
              {trial.problem}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {scene.visualCues.map((cue) => (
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
              </button>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
