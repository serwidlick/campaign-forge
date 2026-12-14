import { useState } from "react";
import { Button } from "@/components/Button";
import type { PlaybackRouting, ScreenSummary } from "@/lib/types";
import type { Scene } from "./model";
import { SceneDialog } from "./SceneDialog";

type Props = { scene: Scene; targets: ScreenSummary[] };

function audioTracks(scene: Scene, poster: boolean) {
  return (
    scene.tracks?.filter(
      (t) => !t.video || (t.video.audio && !t.video.hidden && !poster),
    ) ?? []
  );
}

function audible(route: PlaybackRouting, track: string, target: number) {
  return route.audioTarget
    ? route.audioTarget === target
    : (route.tracks[track]?.includes(target) ?? true);
}

export function RoutingSummary({
  scene,
  targets,
  route,
}: Props & { route: PlaybackRouting }) {
  const audio = audioTracks(scene, route.poster);
  return (
    <div className="space-y-1 text-xs">
      {route.poster && (
        <p className="text-amber-200">First frame only · video sound off</p>
      )}
      {targets.map((s) => {
        const tracks = audio.filter((t) => audible(route, t.id, s.target));
        return (
          <p key={s.target} className="break-words">
            <b>Screen {s.target}</b> ·{" "}
            {tracks.map((t) => t.name).join(", ") || "No sound"}
          </p>
        );
      })}
    </div>
  );
}

export function MediaDestinations({
  scene,
  targets,
  previous,
  close,
  review,
}: Props & {
  previous?: PlaybackRouting;
  close: () => void;
  review: (route: PlaybackRouting) => void;
}) {
  const [route, setRoute] = useState<PlaybackRouting>({
    poster: false,
    audioTarget: previous?.audioTarget ?? 0,
    tracks: previous?.tracks ?? {},
  });
  const video = scene.tracks?.find((t) => t.video && !t.video.hidden);
  const tracks = audioTracks(scene, route.poster);
  const unavailable = targets.flatMap((s) => {
    const caps = s.mediaCapabilities;
    const problems = [];
    if (video && !route.poster && (!caps?.video || caps.reducedMotion))
      problems.push("choose a still frame or another screen");
    if (!caps?.audio && tracks.some((t) => audible(route, t.id, s.target)))
      problems.push("change sound destinations");
    return problems.length
      ? ["Screen " + s.target + " · " + problems.join(" and ")]
      : [];
  });
  function toggle(id: string, target: number) {
    const list = route.tracks[id] ?? targets.map((s) => s.target);
    const next = list.includes(target)
      ? list.filter((n) => n !== target)
      : [...list, target];
    setRoute({ ...route, tracks: { ...route.tracks, [id]: next } });
  }
  return (
    <SceneDialog title="Playback destinations" close={close}>
      <p className="text-xs text-ink-300">
        Check which screens receive each track. These choices stay with this
        selection while you prepare the next scene.
      </p>
      {video && (
        <fieldset className="space-y-2">
          <legend className="font-medium">Video · {video.name}</legend>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={route.poster}
              onChange={(e) => setRoute({ ...route, poster: e.target.checked })}
            />{" "}
            First frame only · video sound off
          </label>
        </fieldset>
      )}
      {!!tracks.length && targets.length > 1 && (
        <label className="flex flex-wrap items-center gap-2">
          Sound
          <select
            aria-label="Sound destinations"
            className="min-w-0 flex-1 rounded border border-ink-700 bg-ink-950 p-2"
            value={route.audioTarget}
            onChange={(e) =>
              setRoute({ ...route, audioTarget: Number(e.target.value) })
            }
          >
            <option value={0}>Follow scene · all selected screens</option>
            <optgroup label="Sound on one screen">
              {targets.map((s) => (
                <option value={s.target} key={s.target}>
                  Screen {s.target} only
                </option>
              ))}
            </optgroup>
          </select>
        </label>
      )}
      {!route.audioTarget &&
        tracks.map((t) => (
          <fieldset key={t.id} className="flex flex-wrap gap-x-4 gap-y-1">
            <legend className="mb-1 font-medium break-words">
              {t.name} {t.manual ? "· manual" : ""}
            </legend>
            {targets.map((s) => (
              <label key={s.target} className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={audible(route, t.id, s.target)}
                  onChange={() => toggle(t.id, s.target)}
                />{" "}
                Screen {s.target}
              </label>
            ))}
          </fieldset>
        ))}
      {route.audioTarget !== 0 && (
        <RoutingSummary scene={scene} targets={targets} route={route} />
      )}
      {unavailable.map((msg) => (
        <p key={msg} role="alert" className="text-xs text-amber-200">
          {msg}
        </p>
      ))}
      <footer className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!!unavailable.length || !targets.length}
          onClick={() =>
            review({
              ...route,
              tracks: route.audioTarget
                ? {}
                : Object.fromEntries(
                    tracks
                      .filter((t) => route.tracks[t.id])
                      .map((t) => [t.id, route.tracks[t.id]!]),
                  ),
            })
          }
        >
          Review preview
        </Button>
      </footer>
    </SceneDialog>
  );
}
