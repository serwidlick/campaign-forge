import { useMemo, useState, type ComponentProps } from "react";
import { PlayerDisplay } from "@/features/table/PlayerDisplay";
import { useCampaignStore } from "@/stores/campaign-store";
import type { ScreenSummary } from "@/lib/types";
import { canManageMedia, sceneCutUrl } from "@/lib/tauri";
import { trackCut } from "../media-model";
import { channelLabel } from "../channel-label";
import { videoTrial } from "./video-trial";
import { countdownPreview } from "./countdown-preview";
import { choice } from "../scene-style";
import { TrialSound } from "../VisualCueTrial";
import { usePreviewTrials } from "../use-visual-trial";
import {
  visualPreset,
  isWeather,
  defaultWeatherStrength,
} from "../visual-presets";
import { members } from "../visual-groups";
import {
  lowersDuringCues,
  videoTracks,
  visibleVideos,
  type Library,
  type Scene,
} from "../model";

import { aspectRatio } from "./use-preview-ready";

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
        onStatus={(state, bounds, current, plane) => {
          setUnavailable(state === "unavailable");
          props.onStatus?.(state, bounds, current, plane);
        }}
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
  const missing: string[] = [];
  const videos = videoTracks(scene);
  for (const [index, track] of videos.entries()) {
    if (track.video.hidden) continue;
    const videoNumber = videos.length > 1 ? index + 1 : undefined;
    const cut = trackCut(track, library);
    // Keep the original layer numbers, even if the GM must relink a copy.
    // Routing and Show still validate the complete scene independently.
    if (!cut?.video || !cut.videoTiming) {
      missing.push(channelLabel(scene, { ...track, videoNumber }));
      continue;
    }
    sources.set(track.id, {
      src: sceneCutUrl(campaignId, track.clipId, cut.id, cut.revision, "video"),
      label: "Poster for " + track.name,
    });
    tracks.push({
      ...track,
      videoNumber,
      ...cut.videoTiming,
      lowerDuringCues: lowersDuringCues(track),
      rate: track.video.rate,
      durationMs: cut.endMs - cut.startMs,
    });
  }
  return {
    missing,
    media: tracks.length
      ? { tracks, localVideo: (id: string) => sources.get(id)! }
      : undefined,
  };
}

export function PreviewFrames({
  scene,
  library,
  data,
  poster,
  fade = false,
  targets,
  report,
}: {
  scene: Scene;
  library: Library;
  data: string;
  poster?: boolean;
  fade?: boolean;
  targets?: ScreenSummary[];
  report?: (ratio: string, ready: boolean) => void;
}) {
  const rehearsal = usePreviewTrials(scene);
  const { active, pending, problem, toggle, visual } = rehearsal;
  const groups = scene.visualCueGroups?.length
    ? scene.visualCueGroups
    : [undefined];
  const campaignId = useCampaignStore((s) => s.campaign?.id);
  const video = useMemo(
    () => (poster ? undefined : privateVideo(scene, library, campaignId)),
    [scene, library, poster, campaignId],
  );
  const media = video?.media;
  const [trial, setTrial] = useState<{
    media: NonNullable<typeof media>;
    starts: ReadonlyMap<string, number>;
  }>();
  if (trial && trial.media !== media) setTrial(undefined);
  const starts = trial?.media === media ? trial?.starts : undefined;
  const automatic = media?.tracks.filter((track) => !track.manual) ?? [];
  const playing = automatic.some((track) => starts?.has(track.id));
  function change(ids: string[], play: boolean) {
    if (!media) return;
    const next = new Map(starts);
    const at = Math.floor(now());
    for (const id of ids) {
      if (play) next.set(id, at);
      else next.delete(id);
    }
    setTrial({ media, starts: next });
  }
  const playback = useMemo(
    () => media && videoTrial(media.tracks, starts),
    [media, starts],
  );
  const output = {
    state: "present",
    // Toggling the Show option rehearses the same 180 ms TV transition.
    revision: fade ? 1 : 0,
    fade,
    frame: "draft",
    countdowns: countdownPreview(scene.items),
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
                onStatus={(state) =>
                  report?.(
                    ratio,
                    state === "ready" &&
                      !video?.missing.length &&
                      (!!poster || !!video || !visibleVideos(scene).length),
                  )
                }
                onVisualFailure={rehearsal.failed}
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
      {!!video?.missing.length && (
        <div
          role="status"
          className="space-y-1 text-xs break-words text-amber-300"
        >
          <p>
            These videos are missing from the preview. Relink or approve their
            copies in Media.
          </p>
          <ul>
            {video.missing.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      )}
      {!poster && !video && !!visibleVideos(scene).length && (
        <p role="status" className="text-xs text-amber-300">
          Video preview unavailable here. Review on the campaign computer or
          choose First frame only.
        </p>
      )}
      {media && (
        <section aria-label="Preview videos" className="space-y-1 text-xs">
          <p className="text-ink-300">Video rehearsal · private and muted</p>
          {!!automatic.length && (
            <button
              type="button"
              aria-pressed={playing}
              onClick={() =>
                change(
                  automatic.map((track) => track.id),
                  !playing,
                )
              }
              className={
                choice +
                " min-h-8 border border-ink-700 aria-pressed:border-ember-400"
              }
            >
              {playing ? "Stop on-show videos" : "Play on-show videos"}
            </button>
          )}
          {media.tracks.map((track) => {
            if (!track.manual) return null;
            const active = starts?.has(track.id);
            const label = channelLabel(scene, track);
            return (
              <div key={track.id} className="flex flex-wrap items-center gap-1">
                <span className="min-w-0 flex-1 break-words">{label}</span>
                <button
                  type="button"
                  className={choice + " min-h-8 border border-ink-700"}
                  aria-label={(active ? "Restart " : "Play ") + label}
                  onClick={() => change([track.id], true)}
                >
                  {active ? "Restart" : "Play"}
                </button>
                {active && (
                  <button
                    type="button"
                    className={choice + " min-h-8 border border-ink-700"}
                    aria-label={"Stop " + label}
                    onClick={() => change([track.id], false)}
                  >
                    Stop
                  </button>
                )}
              </div>
            );
          })}
        </section>
      )}
      {!!scene.visualCues?.length && (
        <section aria-label="Preview visual cues" className="mt-3 space-y-2">
          <p className="text-xs text-ink-300">
            Visual cues · Try here is private
            {canManageMedia() &&
              scene.visualCues.some((cue) => cue.trackId) &&
              " · Includes linked sounds on this device"}
            {groups.some((g) => g?.mode === "together") &&
              " · Try all is silent"}
          </p>
          {active.map(
            ({ cue, seq, groupId }) =>
              !groupId &&
              cue.trackId && (
                <TrialSound
                  key={seq}
                  cue={cue}
                  scene={scene}
                  library={library}
                />
              ),
          )}
          {!!pending.length && <p role="status">Checking scene sources…</p>}
          {problem && (
            <p
              role="alert"
              className="text-xs whitespace-pre-line text-amber-300"
            >
              {problem}
            </p>
          )}
          {groups.map((group) => {
            const cues = members(scene, group?.id);
            if (!cues.length) return null;
            const started = group && rehearsal.playingGroup(group);
            return (
              <div key={group?.id ?? "ungrouped"} className="space-y-2">
                {group && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                    <strong className="min-w-0 break-words">
                      {group.name}
                    </strong>
                    {group.mode === "together" && (
                      <button
                        type="button"
                        aria-pressed={!!started}
                        aria-label={
                          (started ? "Stop " : "Try all in ") + group.name
                        }
                        onClick={() => rehearsal.toggleGroup(group)}
                        className="min-h-8 rounded-md border border-ink-700 px-2 hover:border-ember-400 aria-pressed:border-ember-400 aria-pressed:bg-ember-500/15"
                      >
                        {started ? "Stop group" : "Try all"}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {cues.map((cue) => {
                    const running = rehearsal.playing(cue);
                    return (
                      <button
                        type="button"
                        key={cue.id}
                        aria-pressed={running}
                        onClick={() => toggle(cue)}
                        className="max-w-full rounded-md border border-ink-700 px-2.5 py-2 text-xs break-words hover:border-ember-400 aria-pressed:border-ember-400 aria-pressed:bg-ember-500/15 aria-pressed:text-ember-300 disabled:opacity-50"
                      >
                        {cue.name}
                        {cue.cueEvent === "show"
                          ? " · On Show"
                          : cue.cueEvent === "turn"
                            ? " · Public turn"
                            : ""}{" "}
                        · {running ? "Stop" : "Try here"}
                        <span className="block text-[11px] text-ink-300">
                          {visualPreset(cue.kind)?.label}
                          {isWeather(cue.kind) &&
                            " · Strength " +
                              (cue.strength ?? defaultWeatherStrength) +
                              "%"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>
      )}
    </>
  );
}
